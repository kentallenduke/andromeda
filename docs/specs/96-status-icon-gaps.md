# Spec 96: equal visible gaps between status icons

User request 2026-11-29. Status icons used to sit **6 px** apart box to box (spec 05's icon
gap), but symbolic glyphs leave different amounts of empty space at their sides inside their
square boxes. So the space you actually see between neighbors varied: at scale 1.5, coffee →
wired network → Bluetooth → power measured 11, 14 and 16 physical px between glyphs (Bluetooth
is only 14 px wide inside its 24 px box). From now on, the gap between the **visible glyphs** is equal.

Part of the `status-icons` feature (`features/statusIcons.js`, modes user, unlock-dialog, gdm).
No new key.

## Behavior

- In the Quick Settings status icon row (`.andromeda-status-indicators`, Quick Settings'
  `_indicators`), the space from one item's rightmost visible ink to the next item's leftmost
  visible ink is **6 logical px** (`STATUS_ICON_GAP`). It holds on the main top bar, the lock
  screen, the login screen and the mirrored status pill on secondary displays (spec 84).
- Neighbors are the visible leaves of the row in order, across indicator groups: an icon at
  the end of one group and the first icon of the next group are neighbors, the same as two
  icons inside one group. Hidden actors don't count.
- Text (`St.Label`, e.g. the battery percentage) has ink to its edges. Inside the battery group
  (`.power-status`), the battery icon and its percentage keep the current **4 px** visible
  gap instead of 6.
- Icon sizes, vertical placement, the row's outer padding and the pill's padding stay as they
  are. Only horizontal spacing changes. The first visible leaf has no leading space. Its glyph's
  own side space stays inside its box, like today.
- Where reaching the gap would need a negative box gap (two glyphs that both have wide side
  space), the box gap is 0. Never use negative margins (AGENTS.md).
- Icons from other extensions (`addExternalIndicator`) are measured the same way. An icon that
  can't be measured (not an SVG, missing file, load error) counts as ink to its box edges, which
  gives today's box-to-box spacing.

## Measuring a glyph

- Resolve the icon's current GIcon (`gicon`, or `fallback-gicon` when the theme lacks the
  first) to a file through St's icon theme at the icon's effective size and the stage scale
  factor, the way St itself picks the file. Themed icons follow the user's icon theme.
- Read the file in process, synchronously and once: render the SVG with librsvg
  (`gi://Rsvg?version=2.0`, imported lazily; if the import fails, every icon counts as
  unmeasurable). Never use GdkPixbuf's file loaders or `St.TextureCache` for this; on GNOME 51
  they go through glycin (a subprocess, and the async path has frozen the Shell before).
- Ink is the horizontal extent of the pixels with alpha ≥ 64/255 in the rendered image. Don't
  trust an SVG's geometry boxes alone: hidden or transparent helper shapes would count as ink.
- Store the left and right side space as fractions of the icon's width, cached per
  (file, rendered size). At layout time, side space in logical px = fraction × effective icon
  size. Each computed box gap is rounded to a whole logical px.
- Effective icon size comes from the icon's `icon_size` or its theme node's `icon-size`, never
  from `get_allocation_box()` or a `get_preferred_*` call outside layout.

## Applying the gaps

- The row's own `spacing` and its groups' spacing go to 0 while the feature is on (CSS under
  `.andromeda-status-indicators`). Each visible leaf after the first gets its computed box gap
  as an inline `margin-left` (inline, because St reapplies CSS margins on every restyle, see
  AGENTS.md). Keep whatever inline style the actor already had, and restore it exactly on
  disable() and when an actor leaves the row.
- Recompute when a leaf's `visible`, `gicon`, `fallback-gicon` or `icon-size` changes, when an
  actor is added to or removed from the row or a group (including groups added later by other
  extensions), when the icon theme changes and when the scale factor changes. Coalesce the
  triggers into one Meta later (`BEFORE_REDRAW`) or idle per frame. Never compute or restyle
  from allocation, `notify::width` or a map/unmap handler.
- The secondary display's `StatusMirror` copies each icon and label's `style` too, so mirrored
  rows get the same margins. Hide-volume (`status-icons-hide-volume`) and the offline network
  icon keep working: the hidden volume group isn't a leaf, and the offline icon is measured
  like any other.

## disable()

Removes every inline margin it added (restoring the previous inline style), the CSS spacing
override, every signal, the cache and the pending later.

## Checks

- Unit test (`tools/status-icon-gaps-test.js`, run by `tools/run-unit-tests.sh`): the pure gap
  math (side space fractions + sizes → box gaps, rounding, clamp at 0, label edges, the 4 px
  battery pair, hidden leaves skipped, groups flattened) and the ink scan on small synthetic
  SVGs (a centered narrow bar, a full-width square, an SVG with a transparent helper rect).
- Probe step `statusIconGaps` in `tools/probe/probe-ext/extension.js` (+ `tools/probe/coverage.json`):
  with the real Adwaita icons in the headless shell, read each visible leaf's stored allocation
  and the measured side space, and assert that every neighbor pair's visible gap is 6 logical px
  (4 for battery → percentage) within 1 physical px, at `PROBE_SCALE=1`, `1.6666667` and `2`.
  Also assert that `bluetooth-active-symbolic` measures narrower than `network-wired-symbolic`,
  so a scan that finds nothing fails loudly.
- No `JS ERROR` / `CRITICAL` in the probe log; disable() leaves no inline margin behind
  (the probe checks the row's leaves after disabling the feature).

## Rev 1 (2026-11-29, user): Bluetooth top bar icon shows the connected dots

GNOME shows the top bar Bluetooth icon only while a device is connected, as plain
`bluetooth-active-symbolic`. Andromeda shows its connected icon instead: the rune with a dot on
each side (`icons/andromeda-bluetooth-connected-symbolic.svg`, the same icon the Quick Settings
Bluetooth tile rests on when connected, spec 01), like Android's connected Bluetooth status icon.

- Part of `status-icons` (`features/statusIcons.js`); no new key. Modes stay user, unlock-dialog, gdm.
- Applies to Quick Settings' `_bluetooth._indicator` (the indicator St.Icon). Set its `gicon` to a
  `Gio.FileIcon` for the extension's SVG once the indicator exists (the same `_sync` retry that
  finds `_indicators`). GNOME sets this icon's name once at construction and only toggles its
  visibility after that, so no other trigger is needed. If something else (another extension)
  later replaces the icon, leave theirs alone.
- Visibility stays GNOME's: shown only while at least one device is connected.
- Gaps (this spec) measure the new glyph like any other: the dots widen its ink to nearly the
  full box, so the Bluetooth gaps get smaller box gaps automatically. The secondary display's
  `StatusMirror` must show the same icon (check that it copies `gicon`; fix it if it only copies
  `icon_name`).
- disable(): if the indicator still shows Andromeda's icon, set `icon_name =
  'bluetooth-active-symbolic'` back. Disconnect anything connected.
- Checks: in probe step `statusIconGaps`, find the real `_bluetooth._indicator` (when present) and
  assert its gicon is a FileIcon for `andromeda-bluetooth-connected-symbolic.svg` while the feature
  is on and `bluetooth-active-symbolic` after the feature is disabled. Also assert the connected
  SVG measures wider ink than `bluetooth-active-symbolic` (fixture icon), so the gap code sees
  the dots.

## Rev 2 (2026-11-29, user): headset icon in the top bar while headphones are the output

With "Hide volume icon" (`status-icons-hide-volume`, default on) the top bar shows no audio icon,
so nothing tells you a wired headphone or a Bluetooth headset is where the sound goes. Like
Android's headset status icon: while the default output is headphones or a headset, the volume
indicator stays in the top bar showing only the device glyph; on speakers it stays hidden.

- Part of `status-icons` (`features/statusIcons.js`); no new key, no new row. Modes unchanged.
- Hide on: the volume indicator (`qs._volumeOutput`) is in `_indicators` exactly while the default
  sink is headphones/headset, with `_indicator.icon_name` set to `audio-headset-symbolic` or
  `audio-headphones-symbolic`. It shows that glyph whatever the level: muted or at 0 still shows
  the headset, never `audio-volume-muted`. On speakers, no sink, or unknown, it's hidden as today.
- Hide off: unchanged (the level glyph, headset glyph when headphones and not muted).
- Detection is the same rule as `lib/audioIcons.js` `outputIcon()` (UI device icon/port, card port,
  sink form factor, card), minus its mute/zero check. Split that rule into one exported helper
  (e.g. `outputHeadphoneKind(output)` → headset/headphones name or null) and use it from
  `outputIcon()`, so the OSD (spec 04 Rev 3), Quick Settings and the top bar never disagree.
  Like `outputHeadphoneIcon()`, it must ignore the `showOSD()` guard.
- Trigger: the output slider's `stream-updated` (`acquireOutputIcons` already emits it on default
  sink, port, device and card changes). Connect after the stock OutputIndicator handler so the
  stock handler's `icon_name`/`visible` write is overridden in the same emission, then apply
  the hide/show reparent in one coalesced idle or Meta later, never inside the signal. Reuse
  `_hidden`/`_restore()` so the restored position is GNOME's. No polling.
- The stock handler sets `_indicator.visible = icon !== null`; keep the indicator visible while
  shown for headphones.
- Gaps (this spec) must remeasure when the indicator appears, leaves or changes glyph; the
  secondary display's `StatusMirror` must show the same icon (check it follows `icon_name`
  changes and the indicator's reparenting).
- Scrolling on the icon changes the volume and shows the OSD, as stock does.
- disable(): restore today's stock state (indicator back in place, stock `getIcon()` glyph via
  `output._updateIcon()` + `stream-updated`, as the override's release already does). Remove
  every idle/later.
- Prefs: the "Hide volume icon" row subtitle (`prefsPages.js` Bar group) becomes
  "The volume slider stays in Quick Settings. A headset icon shows while headphones are connected".
- Checks: probe step `statusIconGaps` (or a new step listed in `tools/probe/coverage.json`) stubs the
  output slider's stream/control like the `osds` step's headset case and, with hide on, asserts:
  headset sink → indicator in `_indicators`, visible, `audio-headset-symbolic`; same while muted;
  speaker sink → not in `_indicators`; hide off → back with the level glyph. Restore the real
  stream/control after. Unit test the split helper in `tools/media-widgets-test.js`.

## Rev 3 (2026-11-29, user): muting keeps the headset glyph everywhere

Bug: with headphones or a headset as the output, muting turns the Quick Settings volume slider's
icon into the speaker with an X (`audio-volume-muted-symbolic`); the volume OSD does the same on a
mute request. The user wants the headset glyph to stay, as the top bar already does with "Hide
volume icon" on.

- Rule: while the default sink is headphones/headset (`outputHeadphoneKind()`), every surface that
  shows the output's icon shows `audio-headset-symbolic` / `audio-headphones-symbolic` whatever the
  mute state or level: the QS output slider's icon button, the QS toolbar/detail icons that use
  `getIcon()` (`features/quickSettings.js`, `features/qsDetails.js`), the top-bar volume indicator
  with "Hide volume icon" on or off, the secondary-bar mirror, and the volume OSD glyph (spec 04).
  The slider at 0 and the stock "Unmute" icon label still tell the mute state.
- Speakers, unknown devices and no sink are unchanged (stock level/muted glyphs).
- `lib/audioIcons.js`: `outputIcon()` drops its mute/zero check, so the `getIcon()` override and
  `outputHeadphoneIcon()` return the device glyph while muted. The `showOSD()` guard stays (the OSD
  still picks its kind from the stock `audio-volume-*` name).
- `features/osd.js` `show()`: a volume request shows the headset glyph when the sink is headphones,
  also for a mute request (`audio-volume-muted-symbolic`) or level 0; the `stream-updated` watcher
  agrees, so there's no flash either way. Speakers keep the request glyph.
- The volume mixer rows (`lib/widgets/volumeMixer.js`) keep their separate mute control's
  `audio-volume-muted-symbolic`; that button is the mute state, not the device.
- Hide-volume off with headphones now shows the headset glyph while muted too (Rev 2 said "level
  glyph when muted"); with speakers it's still the stock level glyph.
- Checks: update the unit asserts in `tools/media-widgets-test.js` (muted sink → headset from
  `getIcon()` and `outputHeadphoneIcon()`), the `osds` probe headset case (mute request and level 0
  with a headset sink → headset glyph; with a speaker sink → muted glyph), and the status-icons
  probe case (hide off + muted headset → headset glyph; hide off + muted speaker → muted glyph).

## Rev 4 (2026-12-07, user): Bluetooth and headset sit left of Wi-Fi/Ethernet

The user wants the Bluetooth icon and the headset icon (Rev 2) to come before the network icon,
on its left. GNOME's order puts the network group (`qs._network`: Wi-Fi/wired/offline icon plus
the VPN icon) far left, before Bluetooth, airplane mode, auto-rotate and the volume/headset icon.

- New row order, left to right in LTR: ... night light, dark mode, DND, backlight, **Bluetooth**,
  airplane mode, auto-rotate, **volume/headset**, **network (VPN + Wi-Fi/wired)**, unsafe mode,
  power profiles, battery (`_system`). Only the network group moves: it goes just below
  `qs._unsafeMode` in `_indicators`. RTL mirrors as stock does (the box flips by itself).
- Part of `status-icons` (`features/statusIcons.js`, modes user, unlock-dialog, gdm). No new key,
  no prefs row.
- Applied once the network group is in `_indicators` (where `_sync()` patches it). Reorder in place
  (`set_child_below_sibling`), so no arrival or leave animation (spec 98) plays and nothing
  flashes. Gaps (this spec) re-measure after the move.
- The volume indicator's hide/restore (Rev 2, `_hidden.following`) must put the headset back left
  of the network group in the new order, also when the network group moved while the volume
  indicator was out of the row.
- The secondary display's status pill (spec 84, `lib/statusMirror.js`) shows the same order,
  whichever of `status-icons` and `secondary-top-bar` enables first. The mirror only rebuilds on
  `child-added`/`child-removed` today, so give it a way to learn about the reorder (an exported
  rebuild request or a signal), not polling.
- External indicators (`addExternalIndicator`) keep their stock place at the row start.
- disable(): the network group goes back to its stock place (just below `qs._darkMode`) after the
  volume indicator is restored, so the stock order comes back exactly.
- Checks: the `statusIconGaps` probe step asserts the order of the visible leaves: Bluetooth and
  the headset (stubbed headset sink, as Rev 2's case) left of the primary network icon, and the
  network group right of `_volumeOutput` and left of `_system`; after the volume indicator hides
  and comes back the order still holds. Run at scale 1, 1.667 and 2.

## Rev — Sync secondary pill order before redraw (2026-12-07)

An idle rebuild could let the secondary pill paint the previous icon order when status icons
were enabled or disabled. The mirror now rebuilds before redraw and cancels a queued rebuild
when its pill is destroyed. The probe checks the first frame showing each new primary order,
and the host test covers reorder, coalescing, and teardown.

## Rev 5 (2026-12-07, user): the battery takes the other icons' color

On a dynamic-color top bar the battery stood out: the symbolic icons beside it (Wi-Fi, Keep display on, the Update
chip) are tinted with the pill's CSS foreground (dark brown on a peach pill), while `paintBattery` drew Android's fixed
black (light) or white (dark) from `BatteryColors.kt`. User: "make the battery match the other icons."

- Every `paintBattery` caller paints with the drawing area's theme-node foreground RGB in place of Android's black or
  white: the top bar icon and the Quick Settings toggle icon (`features/battery.js`), the Quick Settings battery pill
  (`features/quickSettings.js`) and the phone panel header (`features/phone/panel.js`).
- Light or dark alphas are still chosen from that foreground's luminance (`0.2126 r + 0.7152 g + 0.0722 b > 127` means
  the dark-theme set). The alphas stay as `BatteryColors.kt`: frame alone 0.2 light / 0.45 dark; frame behind digits
  0.55 for the light default profile, 0.2 for light colored profiles, 0.55 dark; fill, attribution (bolt, plus) and a
  full battery's body at alpha 1; the cap uses the frame color.
- Default profile: fill = the foreground. The percentage digits are cut out of the icon (Cairo `CLEAR`), so whatever
  is behind the icon (top bar pill, Quick Settings tile, phone panel) shows through them at any pill color.
- Charging (green), error (red) and power saver (yellow) keep their fill colors and Android's black 0.75 digits drawn
  on top: those colors carry meaning.
- The plug-in chip (`_repaintChip`) is unchanged: a green charging battery with black digits on its fixed dark gray
  pill (`.chromeos-battery-chip`), painted with a white foreground so its frame keeps the dark-theme alphas.
- A white foreground gives exactly today's dark-theme colors, and a black foreground gives today's light colors except
  the default profile's digits, which become cut-outs instead of white.
- Checks: `tools/battery-colors-test.js` covers the color table (brown, white and black foregrounds, every profile, the
  full-battery case and the cut-out); probe shots of the top bar at scale 1, 1.667 and 2, both themes, with a tinted pill.

## Rev 6 (2026-12-07, user): Bluetooth sits between the headset and Wi-Fi/Ethernet

User: "When connecting to a headset, the bluetooth icon should go in front of the headset one." The user reads the row
from the battery end (Rev 4: "after the Wifi/ethernet icon (left of it)"), so "in front of" is the side nearer
Wi-Fi: right of the headset in LTR. With a Bluetooth headset connected the row read Bluetooth, headset, Wi-Fi; it now
reads headset, Bluetooth, Wi-Fi.

- New row order, left to right in LTR: ... night light, dark mode, DND, backlight, airplane mode, auto-rotate,
  **volume/headset**, **Bluetooth**, **network (VPN + Wi-Fi/wired)**, unsafe mode, power profiles, battery
  (`_system`). Rev 4 moved the network group; now `qs._bluetooth` also moves, in place, just below `qs._network`
  (so between `_volumeOutput` and the network group). RTL mirrors by itself.
- Same rules as Rev 4: `set_child_below_sibling`, no arrival or leave animation, gaps re-measure, the secondary pill
  is told through `notifyStatusOrderChanged`. Nothing moves when `qs._bluetooth` is null (no Bluetooth stack) or not
  in `_indicators`.
- The volume indicator's hide/restore must put the headset back left of Bluetooth (left of the network group when
  there is no Bluetooth indicator), also when they moved while the volume indicator was out of the row.
- disable(): Bluetooth goes back to its stock place, just below `qs._rfkill`, along with the network group's restore
  and after the volume indicator is restored, so the stock order comes back exactly.
- Checks: the `statusIconGaps` order assertion becomes headset, then the Bluetooth group, then the primary network
  icon, also after the volume indicator hides and comes back. Run at scale 1, 1.667 and 2.

## Rev 7 (2026-12-09, user): the battery follows Large Text
The user saw the top bar battery stay the same size under Large Text while the other status icons grew. The battery
is drawn, not an icon: it was sized from a fixed 13 logical px height (`BATTERY_HEIGHT`, the 13sp of the Googlebook
status bar). Like an sp size, it now scales with the text scale: its height comes from the stylesheet in `em`
(13px at the default text size), read from the drawing's theme node and refreshed on style changes, and its width
keeps following `batteryIconSize()`. The charging chip that grows over the battery scales with the same ratio, capped
at the top bar's height. Every size stays the same at the default text size.
