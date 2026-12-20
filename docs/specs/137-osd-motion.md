# 137 — Every on-screen display's icon moves

User, 2026-12-15: "Look at all of the OSDs … check if all of them animate. If there are some that don't, generate mockups", then
"Do everything you proposed. Also, make sure the icons themselves animate".
Mockups: https://claude.ai/artifact/AEQ9LVJzRkf6X2C2DCCX3z (entrance A, all icon motions approved).

Already fine and unchanged: the desk switcher's outline and name pill (they slide, spec 42), dictation (spec 103), the
Quick Settings motions (spec 90).
Replaces spec 101's "an OSD that appears shows the current icon at rest".
No settings key and no prefs row: always on with "On-screen displays".

## 1. Icon motions (`lib/osdIconMotion.js`, done)

`osdIconMotion(name)` gives `{definition, from, to, event}` for airplane mode, Bluetooth, touchpad, rotation lock, eject and
copy, or null. `paintOsdIcon(cr, motion, t)` draws it on a 16 grid: t = 0 is the frame before the motion, t ≥ duration is rest.
`ICON_SHAKE` and `ICON_POP` move an icon that keeps its texture. Over 100% volume is state 4 of `VolumeMotion`.

## 2. The generic pill's icon: `OsdGlyph` (new, `lib/osdGlyph.js`)

A widget of the icon's size (20 px) with an `St.Icon` and a drawing area that overflows it as `SliderGlyph`'s does (export and
reuse `SliderGlyphLayout`). It has a `gicon` getter (probes read it), `setGicon(gicon, {motion, play, lead})`, and cleans up
its timeline and lead timer when destroyed.

- `osdIconMotion(first themed name)` not null: always drawn, also at rest; the texture stays hidden.
- "Nothing playing" (the `nothingPlaying()` branch of `showAll`): the texture with `ICON_SHAKE`.
- Any other icon, also a non-themed `GIcon`: the texture with `ICON_POP`.
- Transforms go on the `St.Icon` (`translation_x`, `scale_x/y` around its center, `opacity`), x times `icon_size / 16 * scale_factor`.

When it plays:

| Request | Plays |
|---|---|
| the pill opens (it wasn't visible) | yes, after the lead (150 ms); until then the t = 0 frame shows |
| pill visible, different icon | yes, at once |
| pill visible, same icon, a state or a popped icon | no |
| pill visible, same icon, an event (eject, copy, nothing playing) | yes, unless that motion is still waiting or running |

Text (user, 2026-12-15: "there should be text that says what it is, just like the other OSDs"): GNOME sends touchpad, rotation
lock and eject with an icon only. A request without a label and a level gets "Touchpad Enabled" / "Touchpad Disabled",
"Rotation Locked" / "Rotation Unlocked" or "Eject" (`osdLabel()`), the wording of GNOME's "Airplane Mode Enabled".
A label the request does carry wins. Other icons without a label stay a circle.

## 3. Pill entrance A ("Rise and open") for the bottom displays

The generic pill, and the microphone pill, which is the same surface:
- It appears as a circle: width 56 · sf (its height), centered, 24 · sf px below its place, opacity 0.
- Opacity 0 → 255 in 100 ms (STANDARD_DECELERATE, as today). `translation_y` 24 · sf → 0 in 350 ms EMPHASIZED_DECELERATE.
- Width and x go to the natural size in 350 ms EMPHASIZED_DECELERATE after a 100 ms delay, so the pill stays centered.
  Without a label it is already a circle and only rises.
- While it opens the label keeps its natural width and is clipped, never ellipsized. The icon circle never moves inside the pill.
- When it ends the width is natural again (`width = -1`), so Large Text and later requests size it as today.
- Leaving: fade in 150 ms (STANDARD_ACCELERATE). Nothing moves.
- A request while the pill is visible (or fading out) never replays the entrance. If its width changes, width and x ease
  from where they are to the new natural size, 250 ms EMPHASIZED_DECELERATE, no delay; `translation_y` finishes.
- The frosted-glass surface (spec 136) and the soft shadow follow the pill's real size in every frame.

The keyboard light pill rises the same way but keeps its width. Its fade stays 100 ms both ways.
Volume and brightness (top right) keep today's fade.

## 4. One press animates: volume, brightness, keyboard light, microphone

Today `hide()` drops the content, so the next request builds a new glyph that snaps. Now, when the content is new, the
glyph starts in the state before the press and then moves to the requested one.

State before the press (an `Osd` remembers the last state it showed for each kind, saved when its content goes away):

| Request | Starts from |
|---|---|
| volume, muted | the same level unmuted (state from the thresholds in `show()`; low when the level is 0) |
| volume, not muted | the remembered state if there is one (so muted → waves), else the requested state |
| headphones, muted | same level, not muted |
| headphones, not muted | remembered `{level, muted}` if there is one, else the requested state |
| microphone, muted | the remembered unmuted state, else high |
| microphone, not muted | the remembered state, else muted |
| brightness | the remembered level moved to at most 0.25 from the new one, else the new one |
| keyboard light | the remembered level, else the new one |

- The motion starts after a lead from the moment the display appears: 120 ms for volume and brightness, 150 ms for the
  bottom pills, 0 if the surface was already visible.
- During the lead, updates (`stream-updated`, a second request) only change the state it will go to. They never start it early
  or cancel it. If the final state equals the starting one, nothing plays.
- Muting turns the fill, thumb and glyph gray (`setSliderMuted`) when the lead ends, with the cross. Unmuting shows the accent
  from the first frame and only the icon moves (user, 2026-12-16: gray during the lead flashed before the accent). A drag
  (`drag-begin`) ends the lead at once.
- The slider's fill, thumb and the pill's label show the requested value from the first frame, as today.
- Repeated keys while the display is visible behave as today.

## 5. Night Light button in the brightness display

Its icon is an `OsdGlyph` drawn with `ICON_MOTIONS['night-light']` (states `off`, `on`): at rest when the display
opens, and playing when `checked` changes while it is mapped. Same size (20 px) and colors.

## 6. AXB35 Power's mode display (Andromeda side only)

The companion extension's card (`.axb35-power-osd-container` › `.axb35-power-osd` › `St.Icon.axb35-power-osd-icon`, added to
`Main.layoutManager.uiGroup`, `../axb35-power/lib/osd.js`) is animated from `features/osd.js`, as `features/qsIconMotion.js` does for its indicator.
The companion's code does not change.
- The icon's `icon_name` is one of `power-profile-{power-saver,balanced,performance}-symbolic` = states 0, 1, 2 of
  `ICON_MOTIONS['power-mode']`.
- Mode changes while the card is visible: play from the old mode to the new one. When the card opens: after 120 ms, from the mode it
  last showed; if that is the same mode or none, from `(mode + 2) % 3`, the one before it in the button's cycle.
- A new mode during a motion starts from the last target's rest frame, as the Quick Settings tile does.
- The accent circle is the icon's own background, so it must stay painted while the glyph moves. The stock texture is
  shown again at rest.
- Cards come and go with `monitors-changed` and with the companion itself. Existing and later cards are both picked up, and
  `disable()` gives every icon back exactly as it was.

## 7. A keyboard's Do Not Disturb key

User, 2026-12-15: a Do Not Disturb display only for a keyboard that has the key, never for the Quick Settings tile, animated, and no shortcut of
Andromeda's own. Mockup: https://claude.ai/artifact/M6ovDuFaAJeAbx2NbiaJdr. GNOME 51 ignores the key.
- `OsdFeature` grabs `XF86DoNotDisturb` (evdev 0x24f, no autorepeat; normal, overview and popup modes, not the lock or login screen) and turns `show-banners`
  around, as the stock tile does. Then the normal pill shows "Do Not Disturb Enabled" / "Do Not Disturb Disabled" with
  `notifications-disabled-symbolic` / `preferences-system-notifications-symbolic`, drawn with `ICON_MOTIONS.dnd`.
- If something else already holds the key, nothing happens here. With "On-screen displays" off the key does nothing, as in GNOME.
- Rev 2 (user, 2026-12-16: a custom GNOME shortcut and their keyboard's key both switch it, "the OSD isn't showing up"): the same pill also
  shows when `show-banners` changes within 1.5 s of any grabbed shortcut (`accelerator-activated`), as when a custom shortcut in Settings runs a
  command. Not with Quick Settings open, so the tile still gets none, and not on the lock or login screen. Andromeda still has no shortcut of its own.

## 8. No motion

With animations off or reduced motion (`St.Settings` `enable-animations`, `reduced_motion`), everything appears at rest at
once: no lead, no rise, no opening width. A change of either setting mid-motion settles it. All times go through
`motionTime` / `adjustAnimationTime` so Shell's slow-down factor applies.

## Known limits
- The remembered state is from the last display, so a change made elsewhere in between (Quick Settings, an app) can make the
  next first press start from an older state. It always ends right.
- A shake or pop on a themed icon uses that theme's icon; drawn icons are Adwaita's, like the volume and brightness icons.
- A shortcut's command that takes over 1.5 s to switch Do Not Disturb gets no pill. Switching it by hand elsewhere within 1.5 s of a volume or
  media key does get one. A one-way command that stores the default for the first time gets one too; it still says the right state.
- The same icon requested again during the 150 ms fade-out plays once more.
- On the lock and login screens, with a menu open, the Do Not Disturb key is caught but does nothing. GNOME 51 has no other use for it there.
- Turning on reduced motion in the 75 ms while a slider icon changes sides lets that short fade finish.

## Checks
- `tools/osd-icon-motion-test.js`, `tools/slider-icon-motion-test.js`: drawing. Add `tools/osd-motion-test.js` for the play
  table (§2), the starting states (§4), the lead, width bookkeeping after interrupted entrances and the AXB35 binding/restore.
- Probe step `osdMotion` (`coverage.json`: `features/osd.js`, `lib/osdGlyph.js`, `lib/osdIconMotion.js`, `lib/sliderGlyph.js`; scaled):
  film airplane on/off, touchpad, rotation lock and eject with their text, the Do Not Disturb key on a virtual keyboard, one mute press, one unmute press (one bar color in every painted frame), one mic press and a fake AXB35 card; each must show more than one distinct glyph
  frame and end at rest, the pill must end at its natural width, centered, with `translation_y` 0, and no JS ERROR / CRITICAL.
