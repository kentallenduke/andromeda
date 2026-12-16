# 04 On-screen displays

Board: "OSDs — Googlebook style". Files: new `features/osd.js`, `extension.js` (register
it), `stylesheet.css`, `features/dynamicColor.js` (only if a color role is missing), schema
key + prefs row, probe steps. Also `lib/slider.js` (below) and `features/quickSettings.js`
(import it from there). `features/osdPosition.js` is the banner alignment (spec 03 territory)
and stays as it is.

## Mechanism
GNOME 51's `ui/osdWindow.js`: `Main.osdWindowManager` (an `OsdWindowManager`) keeps one
non-reactive `OsdWindow` per monitor in `Main.uiGroup`. Every caller goes through three
public methods: `show(icon, label, levels)` (`showOne` calls it), `showAll(icon, label,
level, maxLevel)` and `hideAll()`. Callers: `status/volume.js` `showOSD()` (scroll on the
volume indicator; level = volume / max_norm, maxLevel > 1 when amplified),
`shellDBus.js` `ShowOSDAsync` (gsd media keys: volume, brightness, keyboard backlight, mic
mute, airplane, touchpad…), `windowManager.js` `show-osd` (icon + label, no level) and
`switcherPopup.js` (`hideAll`).

- Override those three methods **on the `Main.osdWindowManager` instance** to drive Andromeda's
  own per-monitor OSD actors; the stock windows are never shown. `disable()` deletes the
  overrides (falling back to the prototype), destroys Andromeda's actors and removes every
  timeout. `hideAll` and the "cancel" branch of `show` hide Andromeda's OSD on those monitors.
- Suppress level OSD requests while Quick Settings is open or its menu actor is still visible during closing; hide visible level OSDs when it opens, while icon-and-label-only OSDs remain available.
- Rebuild the per-monitor actors on `Main.layoutManager` `monitors-changed`.
- Each OSD actor lives in `Main.uiGroup` like the stock one, raised to the top on show,
  `reactive: true`. Keep stock timing: visible 1500 ms after the last `show`, fade in/out
  100 ms EASE_OUT_QUAD, level changes ease 100 ms while visible. Call
  `global.compositor.disable_unredirect()` on show / `enable_unredirect()` after hide, paired
  exactly as stock does.
- **Hover holds it:** while the pointer is over an OSD (or a drag is in progress) the hide
  timeout is removed; leaving restarts the full 1500 ms.
- A new `show` while visible updates it in place (kind, icon, label, level) without a fade.
  If the kind changes (e.g. volume → brightness), swap content and position without fading.
- Classify by the icon's name (`Gio.ThemedIcon` names; anything else → generic):
  - `audio-volume-*`, `audio-output-*` with a level → **volume**
  - `display-brightness-*` with a level → **brightness**
  - `keyboard-brightness-*` with a level → **keyboard backlight**
  - anything with a level that isn't one of the above → generic, label = the given label or
    nothing, plus a percentage `Math.round(100 * level / maxLevel) + '%'` as the label when no
    label was given
  - no level → **generic**
  If no `icon` is given, do nothing (stock behavior).
- New GSettings key `osd-enabled` (bool, default true) + a prefs row "Googlebook-style
  on-screen displays". Register as `['osd', OsdFeature, ['user', 'unlock-dialog', 'gdm']]`.

## Shared slider
Move `SliderFill` and `SliderOverlayLayout` (and the four `SLIDER_*` constants) unchanged
from `features/quickSettings.js` to a new `lib/slider.js` and import them in both files.
Read `_restyleSlider` in quickSettings.js for how the overlay is assembled around a stock
`Slider` (`ui/slider.js`); the OSD builds its own `Slider` the same way with its own
`chromeos-osd-slider*` style classes (same values as `chromeos-qs-slider*`: track 32,
radius 12 outer / 2 at the thumb, thumb 3×40 accent, 6 gaps, empty track = tile color,
24px icon placed as the QS slider places it: inside the end of the empty track while it
fits there (QS's rest-icon color), else at the fill's end in onPrimary). The slider's `maximum_value` = maxLevel, so the
amplified range works. The volume slider's icon is the requested speaker icon (`audio-volume-*` as
showOSD passes it), not a music note (amended 2026-10-31).

**Alignment (amended 2026-10-30):** volume and brightness share one box: 364 wide, 56 tall,
top 8 below the top bar, 24 from the edge, so switching between them doesn't jump. The Googlebook's
brightness dialog sits 8 from the top and is 364 wide expanded; the volume dialog's pill is
slider 296 + 12 before it + 4 + 48 button + 4 after = 364, 56 tall. St's CSS `width` is the
content box (padding is added), so set the CSS width to 364 minus the horizontal padding.

## Interaction (user decided: fully interactive)
- **Volume slider** writes through the Quick Settings output slider:
  `Main.panel.statusArea.quickSettings._volumeOutput.quickSettingsItems[0].slider.value`
  (same units: 0…maximum_value). While shown, mirror that slider's `notify::value` back so
  the OSD follows keys and other changes. If the item is missing, the slider is read-only.
- **Brightness slider**: same, through `_brightness.quickSettingsItems[0].slider`. Hidden
  brightness item → read-only.
- **Night Light button** toggles the stock `NightLightToggle`
  (`_nightLight.quickSettingsItems[0]`: call its `clicked`/`checked` path so its GSettings
  binding does the write); its `checked` state shows as the accent fill. Hidden when that
  toggle is hidden.
- **Sound settings button** (user session only; not created in unlock-dialog/gdm): hides the
  OSD, opens the Quick Settings menu, then — after the menu has opened (defer, don't do it
  inside the open) — opens the output slider item's `menu` (the Audio details page of spec
  02 when that feature is on, the stock menu otherwise).
- **Keyboard backlight segments** are buttons: clicking segment *n* sets the level to *n*
  through a `org.gnome.SettingsDaemon.Power.Keyboard` proxy (same interface, path and
  value mapping as stock `status/backlight.js` `DiscreteItem`; read it). Segment count =
  the proxy's `Steps` − 1 (level 0 = off); if `Steps` is unknown or > 10, draw the volume-
  style slider pill at the keyboard-backlight position instead. Filled segments = the
  OSD's level mapped to that count.
- Generic pills take no clicks except hover-hold.
- Every signal on a stock item is connected with `connectObject(…, this)` and disconnected
  on hide and in `disable()`; tolerate stock items being destroyed (`destroy` handler).

## Layout (all dp; mirror left/right in RTL)
All OSDs: panel color, shadow `0 10px 50px rgba(0,0,0,0.25)`, text onSurface.
Top offsets count from the monitor's top plus `Main.panel.height` on the primary monitor
(just the monitor top elsewhere). Bottom ones are 12 above the taskbar's full-height top
edge in the user session when the taskbar is enabled on that monitor (currently every
monitor), calculated from monitor geometry regardless of auto-hide. Otherwise they are
48 above the monitor's bottom edge, including on the lock and login screens; centered
horizontally on the monitor (amended 2026-11-08).

| OSD | Position | Content |
|---|---|---|
| Volume | top right, 24 from the right edge, 8 below the top bar (same top as brightness) | pill 56 tall, width 364, radius 28, padding 0 4 0 12, spacing 4: slider (x_expand) + "Sound settings" button: 32 circle (surfaceContainerHighest) with the 18px `icons/tune-symbolic.svg` (as the QS audio button loads it), centered in a 48×48 transparent target, 8% hover layer on the circle |
| Brightness | top right, 24 from the right edge, 8 below the top bar | 364 wide, padding 8 12, radius 24, spacing 12: same slider + Night Light button: 40 circle, tile fill (off) / accent fill + onPrimary icon (on), `night-light-symbolic` 20px |
| Keyboard backlight | bottom center | pill radius 48, padding 8 6; icon 22px with padding 0 10 then one segment per level: 52×40, margin 0 2, radius 4, first segment 28 on its outer corners, last segment 28 on its outer corners; filled = accent, empty = tile |
| Generic | bottom center | 56 tall pill, radius 28, padding 0 24 0 8, spacing 12: 40 accent circle with the 20px icon in onPrimary, then the label 14px weight 600. No label → just the circle with padding 0 8 |

Muted volume (icon `audio-volume-muted-*` or level 0): the 24px icon shows the muted glyph (it's the
given icon). The meter keeps its level in gray (spec 01, "A muted volume slider keeps its level",
2026-12-15; the fill and thumb kept the accent before).

## Probe
In `tools/probe/probe-ext/extension.js` add an OSD step: call
`Main.osdWindowManager.showAll` with a volume icon (level 0.5, max 1), then a brightness
icon, `keyboard-brightness-symbolic` (level 0.66), and `airplane-mode-symbolic` with label
"Airplane mode"; after each, check the visible Andromeda OSD's kind, its position against the
table, and that no stock `OsdWindow` is visible. Check hover-hold by calling the enter/leave
handlers, `hideAll()`, then disable → `showAll` shows the stock OSD again → re-enable. Don't
click Night Light or set backlight/volume in the probe (they write real settings).
`PROBE_MODE=shots` saves `osd-volume.png`, `osd-brightness.png`, `osd-keyboard.png`,
`osd-generic.png`. Also run it with `SESSION_MODE=gdm` once (no Sound settings button). No
JS ERROR / CRITICAL.

## Rev 1 — inset slider icons and opaque OSDs (user, 2026-11-11)

Brightness and volume use the Material 3 Expressive inset-icon placement. This supersedes
the original shared-slider paragraph's icon position for OSDs only; Quick Settings keeps
its existing end-of-track placement (`iconAtStart: false`).

- With `iconAtStart: true`, keep the icon at the active track's start, inset by 6 dp, in
  onPrimary while `activeEnd >= iconWidth + 2 * padding`. Otherwise place it at
  `restStart + padding` in the inactive track's rest color. It follows the thumb immediately
  while on that side, including at 0%, without intersecting the thumb. If the inactive track
  also cannot contain the icon plus both insets, keep it in the active track. Mirror in RTL.
- Switching sides keeps the existing 75 ms fade out, move, fade in. Keep opacity at zero
  until allocation places the icon on its new side, so it cannot flash at the old position.
  Place the icon in `SliderOverlayLayout.vfunc_allocate` alongside the fill, thumb and rest;
  defer class changes and animations through `onIconPlaced`, with no relayout from allocation.
- Apply this to the slider's glyph, including the volume speaker glyph, rather than any
  separate OSD button. Both brightness and volume use the same `iconAtStart: true`
  constructor. Keyboard brightness currently uses segments; generic OSDs use an icon and
  optional label. Neither uses this slider layout.

Per spec 30 Revs 8/9, every OSD stays opaque and unblurred with `popup-blur-enabled` on or
off, dynamic color on or off, and in light or dark. This includes third-party calls through
`Main.osdWindowManager.show` / `showAll` (Caffeine-style icon-only displays), and stock
`.osd-window` actors when the OSD feature is off. No blur effect or `chromeos-blur` class.
The Googlebook fill is the opaque secondary tone 80 in light / 20 in dark; `panel` already
resolves to this solid color and does not depend on overview or blur state. The no-palette
fallbacks are `#c8cba6` / `#30331d` for both Andromeda and stock OSDs.

**Audit:** OSDs already had no blur callers, and the dynamic panel plus Andromeda's fallback
fills were opaque. Stock's no-palette fill was also opaque, but used GNOME gray in both
schemes; it now shares the Googlebook fallback. The dynamic stock selector also matches the
light fallback selector so the generated palette wins at equal specificity.

**Probe:** the OSD step checks brightness and volume at 0, 0.05, 0.1, 0.5 and 1 in LTR and
RTL: no icon/thumb intersection, correct track and inset, matching color class, and no
fade-in at the old position. The appearance matrix checks all OSD kinds, a Caffeine-style
icon-only `show` call, and the stock fallback for both blur values, both schemes and both
dynamic-colour values (the greeter uses its forced exported scheme). Shots mode adds
`osd-brightness-low.png` and `osd-volume-low.png`. These checks never change volume,
brightness, Night Light or keyboard backlight. Runtime and screenshot checks await a host
probe run; only static checks can run in this worktree's sandbox.
## Rev 2 — Direct dragging and deferred backend levels (user, 2026-11-11)

Volume and brightness keep the initial 250 ms press jump, then set fill progress directly on
every pointer motion. While dragging, target slider notifications and `show()` level updates
retain only the latest backend value without moving the OSD slider. Ignore the direct echo
of our own target write; on release apply the queued level with the normal ease and without
writing it back to the target. Keep volume's `_inDrag` and release feedback behavior.
Check GObject signal metadata before watching optional targets: `stream-updated` belongs to
volume's StreamSlider subclass and is absent on a plain QuickSlider.

The `qsSliderDrags` probe (also in `PROBE_MODE=qs-note`) drives both kinds in ten steps with stub
targets, checks thumb/fill geometry and injects late levels during every step. Brightness uses
a plain QuickSlider; the volume fixture supplies the stream signal, icon and release feedback
interface. Both must enable OSD interaction without forcing reactivity in the probe. No backlight
or audio hardware is required. Runtime validation is pending outside the sandbox.

## Rev 3 — Volume OSD keeps the headphone glyph from the first frame (user, 2026-11-29)

Bug: with wired or Bluetooth headphones/headset as the output, pressing a volume key shows the
speaker glyph (`audio-volume-*`) for a split second, then the headset glyph. gsd-media-keys
always sends an `audio-volume-*` icon; `Osd.show()` puts it on the glyph and the slider's
`stream-updated` watcher swaps in the output slider's headphone-aware `getIcon()` afterwards.
Scrolling on the top-bar icon does the same, because `lib/audioIcons.js` hands stock
`showOSD()` the stock icon on purpose (the OSD picks its kind from `audio-volume-*` names).

Fix: in `show()`, for a volume OSD, set the glyph from the same source the `stream-updated`
watcher uses, the output slider's headphone icon, whenever the output-icon override from
`acquireOutputIcons` is active and reports headphones/headset for the current sink. Otherwise
(speakers, muted, zero volume, no stream, override not acquired) keep today's glyph from the
request's icon and level. `lib/audioIcons.js` exports one helper for this that ignores the
`showOSD()` guard and returns null when the override isn't held, so the first frame and the
watcher always agree (no reverse flash either). The OSD kind detection is unchanged.

The volume OSD probe step adds a case: with the override held and a stub sink that reports a
headset, a `showAll()` with `audio-volume-medium-symbolic` shows `audio-headset-symbolic` on
the glyph at once; with a speaker sink it shows `audio-volume-medium-symbolic`.

## Rev 4 — Sound settings over a fullscreen window opens Quick Settings top right (user, 2026-12-01)

Bug: with a fullscreen window, changing the volume and pressing the volume OSD's Sound settings
button opened Quick Settings (and its Audio page) at the top-left corner of the screen. Fullscreen
hides the top bar, so the Quick Settings indicator is unmapped; stock BoxPointer only positions
itself against a mapped source actor, so the popup stays at (0, 0). Stock `Panel._toggleMenu`
refuses to open an unmapped indicator; the OSD button called `menu.open()` directly.

Behavior:
- When the Quick Settings indicator (`Main.panel.statusArea.quickSettings`) is mapped, the button
  works as before.
- When it isn't mapped because its monitor (the primary, `Main.layoutManager.primaryIndex`) is in
  fullscreen, the button reveals the bars on that monitor the way the launcher does over fullscreen:
  `fullscreen-front`'s `setRevealMonitors('quick-settings', [primaryIndex])`. As soon as the
  indicator is mapped (`notify::mapped`), Quick Settings opens under it and the Audio page follows
  exactly as in the mapped case. If it isn't mapped within 1000 ms, or the `fullscreen-front`
  feature isn't enabled, nothing opens and the hold is dropped (as stock's guard).
- The `quick-settings` hold lasts while the Quick Settings menu is open and is dropped on close
  (`open-state-changed` false), on a new click, on `monitors-changed`, on session-mode change and in
  `disable()`. Once dropped, the bars hide again over the fullscreen window.
- Every other caller that opens Quick Settings with a bare `menu.open()` (app drawer's
  `_openQuickSetting`, the quick toggles widget's More circle) goes through the same helper, so none
  of them can open it at the top left.
- The helper never leaves a BoxPointer opened against an unmapped indicator: if the indicator is
  unmapped and can't be revealed, it doesn't call `open()`.

Probe (`fullscreenGuard` step, which already has a fullscreen Wayland window): with the window
fullscreen and the bars hidden, `showAll` a volume OSD on the primary monitor and click its Sound
settings button. Check that Quick Settings is open, the indicator is mapped, the BoxPointer's
transformed right edge is within 48 logical px of the primary monitor's right edge and its top
edge is at or below the top bar's bottom (never at monitor x/y 0,0), and the unredirect hold pairs.
Close it: the bars hide again and the `quick-settings` hold is gone. Then leave fullscreen and open
Quick Settings by clicking the indicator: same right-edge check. No JS ERROR / CRITICAL. Runs at
scale 1, 1.667 and 2 (the step is `scaled`).

Rev 4 scope notes: the media pill's Audio shortcut, Quick Share's Open settings and the desktop Sound widget
also open through the shared opener. A superseded open request never opens its follow-up page (request serial).
The four-finger Quick Settings swipe over a fullscreen window is unchanged in Rev 4 (follow-up). The probe also
checks that every Quick Settings open over fullscreen happens with the indicator mapped and the bar at rest, that the
first painted popup frame sits in the right half of the monitor, and that the Audio page opens.

Rev 4 follow-ups (known limits, not regressions): Quick Share's D-Bus `OpenSettings` while Quick Settings is already
open on a secondary monitor keeps the secondary anchor (as base); a Media chip Audio shortcut still waiting for the
bar slide isn't cancelled when the chip is destroyed; the probe's first-frame sample uses the next stage paint
(could be a warm-up frame) and skips the Audio check when no output menu exists.

## Rev 5 — media keys with nothing playing (user, 2026-12-15: option A)

With no MPRIS player, gnome-settings-daemon answers a media key with `ShowOSD` and only the icon
`action-unavailable-symbolic`, which the generic OSD drew as a bare prohibition sign. It looked like an error.
Mockups: https://claude.ai/artifact/TmYpn5KkTLqQDVL66qYT9J (A picked; B a gray key without words and C an
"Open <last player>" button not taken).

- `showAll` with that icon, no label and no level becomes the normal generic pill: the pressed key's icon in the
  accent circle and the label "Nothing playing" (the Now Playing widget's words). Same size, place and timing.
- The request doesn't name the key. `OsdFeature` listens to `global.display` `accelerator-activated` and compares the
  action with `get_keybinding_action(keycode, 0 or Control)` for the fixed media keycodes in `lib/mediaKeys.js`: play
  `media-playback-start`, pause `media-playback-pause`, next / previous `media-skip-forward` / `-backward`, stop
  `media-playback-stop`, fast forward / rewind `media-seek-forward` / `-backward` (all `-symbolic`).
- Any other shortcut clears the remembered key, so a media action on a custom shortcut shows `audio-x-generic-symbolic`.
- Requests with a label or a level, per-monitor `show()` and other icons are unchanged.

Known limits: another extension calling `showAll` with the same bare icon gets the same text. Two different media
keys pressed before the first request arrives both show the last key's icon. With "On-screen
displays" off, GNOME's own OSD still shows its icon.

Probe (`osds`): grab play, next, previous, Ctrl+next and one other shortcut, press each on a virtual keyboard, send the request and
check the icon and label on every monitor.
