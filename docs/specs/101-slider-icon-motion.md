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

## Rev 5: Microphone mute (M4) and keyboard light (K1) (user pick, 2026-12-06)

User request: "animate the microphone off/on, and also the keyboard brightness". The user reviewed seven
concepts in a live preview and picked **M4 "Drain, cross and nod"** (M2 with M3's nod) for the microphone and
**K1 "Rays in turn"** for the keyboard light. The reference is `docs/specs/101-mic-keyboard-reference.html`
(`MIC` entry `M4`, `KBD` entry `K1`, with `micFilled()`, `cross()`, `ray()`, `springTo()`, `tw`/`twTo`/`twStep`,
`CAPSULE`, `RING`, `STAND`, `KEY`, `RAYS`, `GROUP`, `FILL`, `DIM`, `micState()`). Port those two entries 1:1;
M1–M3, K2 and K3 are not built. When this text and the reference disagree, the reference wins. This lifts
the base spec's "not animated: the microphone (input) slider, the keyboard backlight OSD" and spec 90's
"Keyboard brightness" exclusion (the tile gets this level glyph, not a spec 90 on/off motion).

**Scope**
- **Microphone (M4):** the Quick Settings input slider icon (stock `InputStreamSlider`, `item._iconButton.child`)
  and the icon in the generic OSD when its icon is a `microphone-sensitivity-*-symbolic` name (the mic-mute key).
- **Keyboard light (K1):** the keyboard backlight OSD icon (`features/osd.js` kind `keyboard`) and the icon of
  the stock Keyboard tile (`Main.panel.statusArea.quickSettings._backlight.quickSettingsItems[0]`, a
  `KeyboardBrightnessToggle`). Stock shows `display-brightness-symbolic` (a sun) on that tile; it now shows the
  keyboard light, matching the Edit tiles catalogue (`keyboard-brightness-symbolic`).
- Still not animated: the Microphone access privacy tile (spec 90 P2 already animates it), the top-bar
  microphone indicators, generic OSDs with any other icon.

**Microphone: M4** (16 grid; Adwaita paths)
- State from the icon name, as V1 does: `microphone-sensitivity-muted|low|medium|high-symbolic` → s = 0…3
  (thresholds stay stock's `getIcon()`). Any other name (`audio-input-microphone-symbolic` before a stream
  exists, and so on) is pass-through, with V1's rules: an instant cut into or out of it, never animated.
- Shapes: capsule = rounded rect x 5…11, y 1…11, r 3; ring = capsule minus the hollow (rounded rect x 7…9,
  y 3…9, r 1), drawn even-odd; stand = the Adwaita stand path (`STAND`). DIM = 0.670588 (Adwaita's
  fill-opacity).
- Three values: fill line `f` (tween, target `FILL[s]` = 11, 8, 6, 1; 200 ms ease-out cubic), cross `x`
  (tween, target 1 when s = 0 else 0; 240 ms ease-out cubic), nod `y` (spring, rest 0). A new target
  mid-tween restarts from the current value (`twTo`).
- **Nod:** when the muted state (s = 0) flips, add +85 (muting, down) or −85 (unmuting, up) grid units/s
  to the spring's velocity; spring ω = 34 / timeScale, ζ = 0.4, with the same integrator as
  `SunMotion` (substeps ≤ 4 ms); clamp y to −2…2. A change only between low, medium and high never nods.
  Settled when `|y| < 1e-4` and `|vel| < 1e-3` (set both to 0) and both tweens are done.
- Draw (`micFilled` + `cross`): translate by (0, y) for the capsule only: the solid capsule clipped to
  y ≥ f, then if f > 1.01 the ring at alpha DIM clipped to y < f. Untranslated: the stand at alpha
  `lerp(1, DIM, x)`. Then the cross: `p1 = clamp(2x)`, `p2 = clamp(2x − 1)`; segment (11, 11)→(11 + 4p1,
  11 + 4p1), then (15, 11)→(15 − 4p2, 11 + 4p2) once p2 > 0; first clear the segments (Cairo
  `Operator.CLEAR` inside a group, as the slashes do) with width 4.2, round caps, then stroke them with
  width 2, round caps, alpha `clamp(3x)`.
- Rest frames (tweens done, y = 0): low, medium and high must match the Adwaita
  `microphone-sensitivity-*-symbolic` SVGs with the existing V1 tolerance. Muted is close to Adwaita but not
  identical (its gap around the cross is a 4.2 clear stroke, Adwaita's is a hand-cut notch); compare it with
  a looser tolerance and say in the test why.

**Keyboard light: K1**
- Level `l` in 0…1 follows the target through the critically damped spring (ω = 20 / timeScale, ζ = 1,
  `springTo` with substeps ≤ 4 ms). Settled as `SunMotion`.
- Draw: the Adwaita key (`KEY` path) filled. Five rays at angles π, 1.25π, 1.5π, 1.75π, 0 (y down) about
  (8, 11), groups 0, 1, 2, 1, 0 (sides, diagonals, top). For each ray, `t = clamp(3l − group)`; stroke the
  segment from radius `6.5 − 0.5t` to `6.5 + 0.5t` (+0.001 so a dot still draws its round caps) at alpha
  `lerp(0.35, 1, t)`, width 2, round caps. At l = 1 this is exactly Adwaita's `keyboard-brightness-symbolic`
  (rays from radius 6 to 7); at l = 0 it is the key with five faint dots.
- The level is continuous: a 2-step keyboard at 50% shows the side rays lit and the diagonals half grown.
  That is intended (no snapping to thirds).
- RTL: mirror about x = 8 (both drawings are symmetric except the mic's cross, which moves to the left).

**Wiring**
- `lib/sliderIconMotion.js`: new `MicMotion` and `KeyboardMotion` with the same API as the others (`snap`,
  `setTarget(target, adjustTime)`, `advance(ms)`, `draw(cr, {size, rtl})`), plus an exported
  `microphoneState(name)` (−1 for pass-through) beside `volumeState`.
- `lib/sliderGlyph.js`: kinds `microphone` and `keyboard`. `keyboard` behaves like `brightness` (always drawn,
  `setLevel(level)`). `microphone` behaves like the speaker V1 path (`setIconName`/`setGicon` parse the name;
  pass-through shows the `St.Icon`); it never uses the headphone path.
- `features/quickSettings.js` `_restyleSlider`, `InputStreamSlider`: `installGlyph('microphone')`;
  `syncIcon` calls `glyph.setIconName(item.getIcon() ?? item.iconName)` on `stream-updated` and
  `notify::icon-name`. The saved icon child is restored exactly like the output slider's.
- Keyboard tile (in `features/quickSettings.js`, next to the other tile restyling): replace the tile's stock
  `_icon` (`tile._box.get_first_child()._icon`, the same lookup as spec 90's `tileIcon`) with a `SliderGlyph`
  kind `keyboard`, `icon_size: 20`, carrying the stock icon's style classes (`quick-toggle-icon`), inserted at
  the icon's index while the stock icon is hidden in place (keep it parented so stock code that sets
  `iconName` still works). Level = `tile._sliderItem.value / 100`, from its `notify::value` (stock `_sync`
  sets it in both slider and discrete modes). On disable/unrestyle destroy the glyph and show the stock icon.
  Check that the chip background, the on/off radius change and the on-accent color still apply (they come
  from `.quick-toggle-icon` selectors), at normal and small (icon-only) tile size.
- `features/osd.js`:
  - Keyboard kind: `this.glyph` becomes a `SliderGlyph` kind `keyboard` (icon_size 24, style class
    `chromeos-osd-slider-icon`, same alignment as now); `_segments(value)` calls `this.glyph.setLevel(value)`;
    the keyboard kind no longer writes `glyph.gicon`.
  - Generic kind: when the request's names include a `microphone-sensitivity-*-symbolic` name, the 20 px
    glyph is a `SliderGlyph` kind `microphone` fed with `setGicon(this._requestIcon)`. Make that a separate
    content variant (e.g. `generic:mic`) so switching between a mic OSD and another generic OSD rebuilds
    the content. Label handling is unchanged.
- Snap, animate-only-while-mapped, reduced-motion and `adjustAnimationTime` rules: exactly as the base spec.
  As in the base spec, an OSD that appears shows the current icon at rest: the mic-mute key's first press
  only animates if the mic OSD was already showing; with the QS open, the icon click always animates.
- Session modes: those of the hosting features (unchanged).

**Checks**
- `tools/slider-icon-motion-test.js`: low/medium/high rest frames match Adwaita (and muted with the looser
  tolerance); the keyboard rest at l = 1 matches Adwaita `keyboard-brightness-symbolic`; every mic transition
  starts on the from-state's rest frame and ends on the to-state's rest after the nod settles (≤ 1 s);
  muted↔unmuted nods (y leaves 0) and low↔high does not; K1's frame at l = 0 has the five dots and at
  l = 1/3 exactly the two side rays at full length; retargets mid-motion are continuous; RTL mirrors.
- Probe (`sliderIconMotion` step): add the mic OSD (`microphone-sensitivity-muted-symbolic` then
  `-high-symbolic` with a level), the keyboard OSD stepping 0 → 1/3 → 2/3 → 1 → 0, and, if the session has a
  Keyboard tile, its level. No JS errors or CRITICALs. Shots mode saves the mic OSD mid-nod, the keyboard OSD
  at each level, and the QS input slider muted, at scale 1, 1.667 and 2. The user has no keyboard backlight,
  so these shots are the only check of K1: if the headless session has no Keyboard tile, fake
  `org.gnome.SettingsDaemon.Power.Keyboard` (Brightness, Steps) on the probe's private bus so the tile shows.

## Rev — Keep the submenu overlay allocated (2026-12-07)

On the first fractional-scale Quick Settings open, tile text can request a new allocation as
Clutter updates stage views. The stock bindings forward that request to the submenu overlay
and its grid placeholder during the traversal. Read the grid's width and the popup's position
from their stored allocations, use stock's deferred offsets, and restore the bindings on disable.

## Rev — One press animates, over 100% is drawn (2026-12-15)
Spec 137 §4 replaces "an OSD that appears shows the current icon at rest", and `audio-volume-overamplified-symbolic` is state 4 of
`VolumeMotion` (two bars grow as the waves fold away) instead of a pass-through name, also in Quick Settings.
