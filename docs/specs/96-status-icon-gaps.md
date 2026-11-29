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
