# 100 — Top bar icons play their Quick Settings motion

User requests (2026-11-29): "the top bar notification bell should also animate when do not disturb is
turned on or off", then "same with night light and all QS items that take that space". Asked how this
combines with spec 98 for icons that only show while on, the user picked **play while arriving**: "The
space opens and the icon plays its tile 'on' animation in place of the plain fade, so both finish
together. Turning it off plays the tile 'off' animation, then the icon fades out as its space closes."

Builds on spec 90 (tile motions, `lib/qsIconMotion.js` `ICON_MOTIONS`, approved over 22 rounds) and
spec 98 (status icon arrivals and leaves). Spec 97 Rev 3 already plays the Power Mode motion on the AXB35
top-bar icon (`features/qsIconMotion.js` `_watchPowerIndicator`, `PowerIndicatorWrapper`,
`IconOverlay`); this generalizes that host. Branch stacked on `98-status-icon-arrivals`.

## Which icons

Top-bar icons whose state follows a Quick Settings tile that has a spec 90 motion. Each plays exactly the
tile's motion (same `ICON_MOTIONS` entry, same `from`/`to` states and variants, same timings; nothing is
retimed). Spec 90's rule holds: an icon owned by another extension never animates.

| Icon | Where | Motion id | Kind |
|---|---|---|---|
| Notification bell (bell / bell-off) | `features/notifications.js` `_icon`, its own right-box button | `dnd` | stays, changes look |
| Focus chip icon | Focus chip (spec 88 arrival) | `focus` | comes and goes |
| Night Light | QS `_nightLight._indicator` | `night-light` | comes and goes |
| Keep display on | Andromeda's indicator (spec 67) | `keep-display-on` | comes and goes |
| Airplane mode | QS rfkill indicator | `airplane` | comes and goes |
| VPN | QS network VPN indicator | `vpn` | comes and goes |
| Bluetooth (connected dots, spec 96 Rev 1) | QS `_bluetooth._indicator` | `bluetooth` | comes and goes |
| Wi-Fi | QS network wireless indicator | `wifi` | stays while the radio is on, changes look |
| Wired | QS network wired indicator | `wired` | stays, changes look |
| Mobile broadband | QS network modem indicator | `mobile` | stays, changes look |
| Camera, microphone, location in use | privacy indicators | `camera` / `microphone` / `location` | comes and goes |
| Power Mode | spec 97 Rev 3 | `power-mode` | already done; unchanged |

Check each row against the running Shell before wiring it: if a row's indicator doesn't exist in GNOME 51
or the state it shows doesn't map onto the tile's states, leave that row out and list it in the commit
message. Wi-Fi/wired/mobile play only on the tile's on/off transitions, never on signal-strength changes
(the tile doesn't animate those either).

## Behavior

1. **Icons that stay** (bell, Wi-Fi, wired, mobile): when the state changes, the top-bar icon plays the
   tile's `from → to` motion in place, then hands back to the static St.Icon, exactly like the tile.
   The bell's dot (bell-dot, unseen notifications) isn't part of the `dnd` motion: when turning DND on,
   the dot is gone from the first frame (the motion starts from the plain bell); when turning DND off with
   unseen notifications, the dot appears when the motion hands back. A ring (new-notification swing) in
   progress stops when DND turns on, before the motion starts.
2. **Icons that come and go, arriving** (the user's pick): when an icon arrives because its toggle turned
   on, spec 98's space opens as usual (200 ms, (0.4, 0, 0.2, 1)) and the icon plays the tile's `off → on`
   motion at its final place from the first frame, instead of the plain fade. The motion starts with
   spec 98's fade still applied for its first 250 ms (so the off glyph doesn't cover the neighbor sliding
   away), then runs at full opacity to its end. Space and motion start together.
3. **Icons that come and go, leaving**: when the toggle turns off, the space stays open while a copy of
   the icon at its place plays the tile's `on → off` motion at full opacity; when that motion ends, spec
   98's leave runs (the copy fades out over 150 ms while the space closes over 200 ms). The copy is the
   motion drawing (not a `Clutter.Clone`, since the source is hidden), non-reactive, no accessible role.
4. **Not played** (the icon just changes or uses plain spec 98 arrive/leave): whenever spec 90 or spec 98
   wouldn't animate: animations off or reduced motion, the top bar not on screen or moving, startup, the
   session-mode turn after unlock, the icon not mapped. An icon that arrives for another reason than
   its toggle turning on (a Bluetooth device
   connecting while Bluetooth was already on; a VPN reconnect) also plays the motion if its `from` state
   is defined by the tile's motion; otherwise it uses the plain spec 98 fade.
5. **Interruptions** follow spec 90: a new state change mid-motion stops the old one and starts from the
   current rest icon. An icon hidden by its owner mid-arrival leaves per spec 98 from what is displayed
   (the off motion doesn't play then). A re-show while the off motion plays turns back into the on motion
   from the current rest state; the space stays open. disable() ends every motion at its static icon.
6. **Times** go through `adjustAnimationTime` only (spec 90's rule: approved at speed 1), not
   `motionTime`. The spec 98 parts keep spec 98's timing.
7. **Scope**: the primary top bar in the user session, like specs 88 and 98. The lock screen, GDM and
   secondary-display mirrors keep static icons.

## Implementation notes

- Generalize the spec 97 Rev 3 host in `features/qsIconMotion.js`: one record per watched top-bar icon
  (icon, container, motion id, state reader, stock icon name), the same `IconOverlay`, wrapper, `writing`
  guard and destroy handling as `_watchPowerIndicator`. Keep the Power Mode record working unchanged
  (its probe step must still pass).
- State readers come from the same sources the tiles use (the tile's `checked` / the GSettings or D-Bus
  property behind it); never infer state from the icon name alone where the tile has a real state.
- Spec 98 hooks: a small interface in `features/statusIcons.js` that lets qsIconMotion claim an arriving
  unit (skip spec 98's fade, keep its space) and hold a leaving unit's space open until a given promise or
  callback finishes, then run spec 98's normal leave with the motion copy as its fade copy. Nothing in
  spec 98 changes when no claim is made.
- Bell: `features/notifications.js` keeps owning the bell icon; it exposes the icon and its DND state to
  the host (or the host reads `show-banners`) and stops `_ring()` playback when DND turns on.
- No per-frame restyles; drawing goes through `IconOverlay`'s repaint like the tiles. Nothing started from
  allocation, map/unmap or `notify::width`; defer to a later as spec 90 does.
- disable(): every overlay and copy destroyed, stock icons restored (only if the icon still shows what we
  wrote), spec 98 claims released, ring state untouched.

## Checks

- Unit: extend the qsIconMotion test (or add `tools/topbar-icon-motion-test.js`) for the state mapping
  table, the bell-dot rule and the arrive/leave sequencing math (fade over the motion's first 250 ms,
  space held until the off motion ends).
- Probe: a step `topBarIconMotion` (listed in `tools/probe/coverage.json`): toggle DND (bell overlay plays,
  ends on bell-off; off with unseen notifications ends on bell-dot), Night Light on (space opens, overlay
  plays `night-light` on, opacity rises during the first 250 ms, final layout = static), Night Light off
  (space held while the off motion plays, then spec 98's leave; final layout = static), Keep display on
  the same. With Quick Settings open, all three top-bar icon motions play and closing the menu lets
  them finish. Disable mid-motion leaves no overlay, copy or uiGroup child.
  No `JS ERROR`, CRITICAL or panel stage-view warnings while motions run. Existing steps
  `statusIconArrival` and the Power Mode motion step still pass.
- Run at `PROBE_SCALE=1`, `1.6666667` and `2` with `MONITOR=2560x1600`; `PROBE_MODE=shots` filmstrip of
  the bell and Night Light.

## Rev 1: Focus chip slot

The Focus chip keeps spec 88's 250 ms slot opening and closing, including the fading leave copy
and reopening from a partially closed slot. Spec 100 changes only the icon motion. The Focus tile's
on motion plays at the final icon position. The off motion plays on a copy while the slot
holds its width, then the copy fades as the gap closes. The spec 88 drop and clone still apply when
the Focus tile motion is unavailable and panel animation is allowed.

With animations off, reduced motion, or any other Behavior 4 condition, the Focus chip and its
neighbors have their final allocation in the first frame.

## Rev 2: hidden status icons stay hidden (user report, 2026-11-30)

Bug: after login the top bar pill showed Night Light and Airplane Mode icons while both were off
(Keep display on too, until it was toggled). `IconOverlay` moves the stock `St.Icon` into its
wrapper on enable and back on teardown. Clutter shows a child when it is added to a parent unless
`hide()` was called while it had no parent (`show-on-set-parent`), so every move made a hidden
indicator visible. Night Light re-syncs only when `NightLightActive` changes and Airplane only when
the rfkill toggle changes, so those ghosts stayed.

- Moving the icon into the wrapper and back keeps its `visible` value exactly, without a transient
  show (no `notify::visible` with `true` for a hidden icon): call `hide()` on a hidden icon while it
  is unparented, before adding it to the new parent. This covers the `St.Bin` (`single`) path too.
- The wrapper's visibility follows the icon after the move, as before.
- Probe (`topBarIconMotion`): with Night Light inactive and airplane mode off, after the feature's
  enable and after a disable and enable cycle, the stock Night Light and Airplane indicators are
  hidden, their wrappers are hidden, no `notify::visible` reported `true` for them, and the pill
  width equals the width without them.

## Rev 2 — Quick Settings open (user, 2026-11-30)
Spec 98 Rev 3: "Quick Settings open → no top-bar motion" is dropped. With the menu open the top-bar icon plays its
tile motion at the same time as the tile, and its space opens or closes per spec 98.

## Rev 3 — the bell's dot grows and shrinks with DND (user, 2026-12-01, Beta 4.1.1)
User: "the notification dot should grow in if there is a pending notification, shrink to zero when going in
do not disturb", and the bell plays 1 to 1 with the Quick Settings tile. Rev 2 already plays the bell with the
menu open. Rev 3 replaces Behavior 1's dot rule (dot gone from the first frame / appears at hand-back):

- The `dnd` motion draws the dot. Its geometry is exactly `icons/bell-dot-symbolic.svg`: dot circle
  center (12.5, 3.5) r 2.5, painted in the icon's **warning** color
  (`icon.get_theme_node().get_icon_colors().warning`, the color St gives the SVG's `class="warning"`); the
  bell is clipped by an even-odd knock-out circle centered on the dot with r 3.6. While animating, the dot
  radius is `2.5·s` and the knock-out radius `3.6·s` (same `s`), so at `s = 0` the bell is whole and at `s = 1`
  the frame equals bell-dot pixel for pixel. The dot and the knock-out don't rotate with the bell's swing
  (they stay in icon space, like the SVG).
- The dot is a variant: the `dnd` definition's variants are `on`, `off` and `off-dot`. The host reads the
  variant from Notifications (the same `unread` state `_syncIcon` uses for bell-dot) when the motion starts;
  `rest(cr, 'off', 'off-dot')` draws bell-dot, `rest(cr, 'off', 'off')` the plain bell.
- **DND on, dot showing** (300 ms, the tile's duration): `s = 1 − prog(t, 0, 200, E.acc)`; the slash draws as
  today (0–300 ms). Without a dot, unchanged.
- **DND off, unseen notifications** (640 ms): the slash withdraws and the bell swings as today; the dot grows
  in with `s = prog(t, 220, 460, E.dec)` (it starts when the slash is gone). It ends on bell-dot, which the
  host hands back to exactly as today. Without unseen notifications, unchanged (ends on bell).
- A notification arriving or the tray opening while the motion runs doesn't change the running drawing; the
  hand-back shows the current icon (bell or bell-dot), as today.
- The stock bell-dot texture stays hidden for the whole motion (no double dot); reduced motion, animations off,
  fullscreen and every other no-motion condition swap the icon with no motion, as today.
- The new-notification ring (chip swing) is unchanged.
- Probe (`topBarIconMotion`, existing bell section): with an unseen notification, DND on starts with
  `fromVariant === 'off-dot'` and a mid-motion sample (t ≈ 100 ms) has a dot radius between 0 and 2.5;
  DND off starts with `toVariant === 'off-dot'`, the dot radius is 0 before 220 ms and the motion hands back
  to bell-dot. Also with Quick Settings open. Unit test the `dnd` definition: `s` at t = 0, 100, 200, 300
  (on) and 220, 340, 460, 640 (off).
- Accepted limit (review, 2026-12-01): a new notification within the 640 ms DND-off motion starts the ring chip,
  which fades the source bell to 0; a sync in that fade ends the overlay early (as before Rev 3), and the chip's bell
  takes over. Not drawn on top of the chip.

## Rev 4 — the bell's ring chip follows Large Text (user, 2026-12-09)
The user saw the bell shrink while its new-notification ring played with Large Text on. The ring plays on an icon
chip (`features/iconChip.js`, also used by the clipboard chip): a pill over the button holding a copy of the icon at
a fixed 16px, while the resting bell grows with the text scale (24px at 1.5). The chip copy now takes the source
icon's shown size (its content box) each time the chip is placed, and the pill grows in proportion (24px tall for a
16px icon), capped at the top bar's height. At the default text size nothing changes. Measured first: the top bar
glyph motions in `features/qsIconMotion.js` already draw at the resting size under Large Text, so they stay as is.
