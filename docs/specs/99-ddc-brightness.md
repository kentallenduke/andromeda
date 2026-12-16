# Spec 99: Brightness slider for external monitors (DDC/CI)

**User request (2026-11-29):** on a desktop with an external monitor, Quick Settings shows no brightness
slider. The user wants one that really changes the monitor's own brightness, as KDE Plasma 6 does out of the box,
plus an expand button beside it (like the volume slider's) to set each monitor separately when there are several.

**Public references:** ChromeOS powerd changes external display brightness over DDC/CI on Chromeboxes
(Chromium OS `platform2/power_manager`: `ExternalBacklightController`, `system/external_display.cc`). KDE
PowerDevil does the same through libddcutil. GNOME 51 does not: Mutter's `MetaBacklight` has only
`MetaBacklightSysfs` (internal panels) and `MetaBacklightRefWhite` (HDR software dimming), and stock
`misc/brightnessManager.js` makes scales only for monitors where `monitor.get_backlight()` is non-null, so
stock `BrightnessItem` (`ui/status/brightness.js`) stays hidden on a desktop.

**Tested on the user's desktop (2026-11-29):** Dell AW2725Q on DP-3, `/dev/i2c-12` ("AMDGPU DM aux hw
bus 3"). `ddcutil detect --terse` takes 0.09 s (5.5 s on a first scan, when it probes every bus),
`ddcutil getvcp 10 --bus 12 --brief` takes 0.12–0.47 s and prints `VCP 10 C 40 100`, and
`ddcutil setvcp 10 40 --bus 12 --noverify` takes 0.32 s and visibly changes the panel.

## How it works

### Access (no root helper)
The `ddcutil` package ships `/usr/lib/udev/rules.d/60-ddcutil-i2c.rules`, which adds `uaccess` to I2C
devices whose parent is a display controller (`ATTRS{class}=="0x03*"`), and
`/usr/lib/modules-load.d/ddcutil.conf`, which loads `i2c-dev`. The seat user then gets an ACL on
`/dev/i2c-*`. Andromeda adds no rule of its own.
- `install.sh`: add `ddcutil` to the `optional` packages, so a failed install doesn't stop the installer.
- `packaging/andromeda.spec`: `Recommends: ddcutil`.

### Backend: `lib/ddcBrightness.js`
A `DdcBrightness` GObject (`GObject.registerClass`, signal `displays-changed`), with no Shell imports so
unit tests can run it with a fake spawner.
- `ddcutil` runs through `Gio.Subprocess` + `communicate_utf8_async` with a `Gio.Cancellable`, never sync.
  If `GLib.find_program_in_path('ddcutil')` is null, the feature stays idle and logs nothing.
- **Detect:** `ddcutil detect --terse`. Parse each `Display N` block for `I2C bus: /dev/i2c-B`,
  `DRM connector: cardX-<CONNECTOR>` and `Monitor: MFG:MODEL:SERIAL`. Each unindented heading ends the
  previous block. Only `Display N` headings start a display block.
  Match a display to a Meta monitor by its connector (the text after `cardX-`, compared with
  `monitor.get_connector()`), falling back to vendor/product/serial. Unmatched displays are dropped.
- **Display objects:** `{connector, bus, name, value, max, available}`, where `name` is
  `monitor.get_display_name()`.
- **Read:** `ddcutil getvcp 10 --bus B --brief`. Parse `VCP 10 C <cur> <max>`; anything else marks the display
  unavailable (DDC/CI off in the monitor menu, a locked picture mode or a sleeping monitor). Reads run
  after detect and when the Quick Settings menu opens. **Never poll** (user rule).
- **Write:** `ddcutil setvcp 10 <n> --bus B --noverify`, with `n = Math.round(fraction * max)`. Each display
  has at most one write in flight. A new value set while one runs replaces the pending one, and the pending
  value is sent when the running write finishes, so a drag sends about 3 writes a second and always ends on
  the last value. No timers. Reads skipped or invalidated by a write run again when the bus's write queue
  drains. Stale read results cannot overwrite a newer write.
- **Hotplug** keeps the current displays through the 1 s `monitors-changed` debounce and until detect
  returns. Displays with the same connector and bus keep their objects and brightness state. Reconcile
  changed, missing and new displays, emit `displays-changed` for a changed set, and discard queued writes
  for displays that were removed or moved to another bus. The first detect runs from `GLib.idle_add` after
  `enable()`.
- `destroy()` cancels the cancellable, removes the timeout and idle sources, and drops every callback, so a
  subprocess that finishes after disable() changes nothing.

### UI: `features/ddcBrightness.js` (`DdcBrightnessFeature`)
- `DdcBrightnessItem extends QuickSlider` (from `resource:///org/gnome/shell/ui/quickSettings.js`), with
  `iconName: 'display-brightness-symbolic'` and `menuButtonAccessibleName: 'Open brightness menu'`. It goes
  in a `SystemIndicator` added with `Main.panel.statusArea.quickSettings.addExternalIndicator()`, like
  `features/keepDisplayOn.js`. Andromeda's `features/quickSettings.js` restyles any `QuickSlider` in the
  grid, so it gets the Android slider and the `chromeos-qs-slider-menu` button without new CSS.
- **Visible** only when at least one available DDC display exists **and** stock `BrightnessItem` is hidden
  (no Mutter backlight). Watch the stock item's `notify::visible`; find it through
  `Main.panel.statusArea.quickSettings._brightness?.quickSettingsItems[0]`.
- **Expand button:** `menuEnabled = displays.length > 1`, as stock does with its scales. With one monitor
  there's no button. The menu has `setHeader('display-brightness-symbolic', 'Brightness')`, then for each
  display a non-reactive name row plus a slider row, the same layout as stock `BrightnessSliderMenu`
  (`PopupMenuItem` with the name, and `PopupBaseMenuItem` holding an `St.Bin.slider-bin` around a
  `Slider`). Rebuild the rows on `displays-changed`.
- **Main slider:** its value is the largest display fraction. Moving it to `v` sets each display to
  `own / max * v`, keeping their relative levels; if every display is at 0, all go to `v`. A per-display
  slider sets only its display, and the main slider follows. Guard against feedback loops with a
  block flag, like stock `_connectSlider`.
- **Menu open:** on the Quick Settings menu's `open-state-changed` (open), read every display again.
- **Night Light pairing (`features/quickSettings.js` `_pairNightLight`, ~line 1259):** today it finds the
  item with `constructor.name === 'BrightnessItem'` and pairs once. Make it pick whichever of
  `BrightnessItem` / `DdcBrightnessItem` is visible (stock first). Unpair and pair again when that changes,
  so the round Night Light button and the "brightness leads the sliders, above volume" order follow the
  visible slider. The existing restore paths must still return the tile when neither slider shows.

### Feature wiring
- `extension.js`: `['ddc-brightness', ['ddcBrightness.js', 'DdcBrightnessFeature'], ['user']]`. It's user mode
  only, so there's no DDC slider on the lock screen.
- Schema key `ddc-brightness-enabled` (b, default true), no prefs row. List it under "Top Bar" in the
  README's "Simpler preferences".
- `disable()`: destroy the item, menu, indicator and backend, and disconnect every signal (`connectObject` /
  `disconnectObject`).

### Not in this spec
- Brightness keys (`screen-brightness-up/down`). Stock binds them at construction to
  `Main.brightnessManager`, and desktop keyboards rarely have them. Added in Rev 2.
- Laptop with a DDC monitor plugged in, where stock `BrightnessItem` is visible: the DDC slider stays hidden.
  Adding DDC rows to the stock menu can come in a later rev.
- Idle dimming of DDC monitors.

## Checks
- `tools/run-unit-tests.sh && tools/lint.sh`, and `glib-compile-schemas --strict --dry-run schemas/`.
- New `tools/ddc-brightness-test.js` (gjs, fake spawner):
  - detect parsing: the 2026-11-29 sample, two displays, an `Invalid display` block;
  - getvcp parsing, including garbage and an error, which mark the display unavailable;
  - write coalescing: 10 sets while a write runs send exactly 2 writes, the last one carrying the final value;
  - a read ignored while a write is pending;
  - main-slider ratio math;
  - nothing runs after `destroy()`.
- Probe step `ddcBrightness` (add to `tools/probe/coverage.json` for `features/ddcBrightness.js`,
  `lib/ddcBrightness.js`, `features/quickSettings.js`): the headless shell has no ddcutil displays. Check
  that the item exists and is hidden, the Night Light tile is still in the grid, and no JS ERROR/CRITICAL
  is logged. Then inject two fake displays through the backend's test hook (no subprocess). Check: the item
  is visible and sits above volume, `menuEnabled` is true, the menu has 2 name rows + 2 sliders, the Night
  Light button sits beside the DDC slider; after disable the stock state is restored. Run at s1, s1667, s2
  and Large Text. Then `tools/probe/select.sh master --run`.
- Live on the desktop (user, after logout/login): dragging moves the AW2725Q's brightness with no shell
  stall (`journalctl -f -o cat /usr/bin/gnome-shell`). After changing brightness with the monitor's own
  buttons, reopening Quick Settings shows the new value. The slider hides when the monitor's DDC/CI is off.

## Rev 1 (2026-11-29): thick per-monitor sliders and model names

**User request:** the user approved the "Proposed" frames on the design canvas
(https://claude.ai/artifact/X2mYvoHasQi8bFXp2s9UkM, artboards "Proposed · expanded (dark/light)"), which they compared
against the real screenshots of the first version.

### 1. Per-monitor sliders use the Android slider
The expanded card's rows use the same thick slider as the main QS slider, not stock GNOME's thin popup `Slider` look:
- the 32 dp track split by a 3 dp thumb 40 dp tall, with a 6 dp gap on each side;
- the active fill in the palette primary, and the inactive track in a tone that contrasts with the card, in both schemes.

Build it from `lib/slider.js` (`SliderFill`, `SliderOverlayLayout`, `SLIDER_THUMB_HEIGHT`), as `features/osd.js` does for
its standalone slider, and keep a real `Slider` underneath for input and accessibility. No icon in the rows. Each row's
name label sits above its slider. The rows' colors come from the same palette roles as the main slider
(`stylesheet.css` static + `features/dynamicColor.js`), scoped to a class on the DDC menu, e.g. `andromeda-ddc-menu`.

### 2. Monitor names: vendor + model
Rows are named from the monitor's EDID, not from Mutter's `get_display_name()` (`Dell Inc. 27"`):
- `vendor` = the display name with the trailing size (`/\s+\d+(\.\d+)?"$/`) and corporate suffixes (`Inc.`, `Corporation`,
  `Corp.`, `Co., Ltd.`, `Ltd.`, `Electronics`, `GmbH`, `AG`, with an optional comma before them) removed.
- `model` = `monitor.get_product()`.
- If the model is empty or `Unknown`, use the full display name.
- Else, if the model's first word equals the vendor's first word (case-insensitive), the name is the model alone
  (`LG ULTRAGEAR`).
- Else it is `${vendor} ${model}`: `Dell AW2725Q`.
- Two rows with the same name get the connector appended: `Dell AW2725Q (DP-3)`.
Put the naming in a pure function in `lib/ddcBrightness.js` with unit tests.

### 3. No expand button with one monitor (user, 2026-11-29)
Unchanged from the first version and now covered by the probe: with a single DDC monitor (a desktop with one screen)
the slider shows without the expand arrow; the arrow appears only with two or more monitors.

### Checks
- Unit tests for the naming cases above (Dell, LG ULTRAGEAR, empty model, duplicate names).
- Probe `ddcBrightness`: with one fake display the item is mapped, `menuEnabled` is false and the menu button isn't
  mapped.
- Probe `ddcBrightness`:
  - the fake displays carry vendor/product, and the rows show the composed names;
  - each row has the slider fill/thumb/rest actors;
  - the fill's width follows the value at s1, s1667 and s2 and with Large Text;
  - no JS ERROR or CRITICAL.

## Rev 2 (2026-12-15): brightness keys, and a monitor that answers late

**User request:** the brightness keys on a NuPhy Air75 V3 do nothing on the desktop. They send the standard codes
(consumer 0x6f and 0x70), but stock has no backlight to step. The AW2725Q had also stopped answering DDC/CI from
2026-12-14 until DDC/CI was switched off and on, and the slider would have stayed away until the next sign-in.

### 1. Brightness keys
- `screen-brightness-up` / `-down` step every available DDC display; `screen-brightness-up-monitor` / `-down-monitor`
  (Shift) step only the display on the current monitor.
- A step is 1/20 of the range, like stock `SCALE_VALUE_N_STEPS`. The brightest display moves by the step and the
  others keep their ratio to it, like the main slider. Values stop at 0 and 1.
- The level shows in the OSD (`display-brightness-symbolic`) on each changed monitor, also at either end of the range.
- When stock has a backlight (`Main.brightnessManager.globalScale`), the keys run the stock handler.
- With no available display to step, a key press looks for one again and changes nothing. Displays that are no longer
  connected don't count.
- `disable()` binds the stock handlers again. Clearing ours with `null` isn't safe: Mutter frees a JS handler
  when it is replaced.

### 2. Look again when Quick Settings opens
`DdcBrightness.rescan()` reads the known displays, or runs a new detect when there are none. Only one rescan runs at a
time, and none while the sign-in or hotplug detect is on its way, so a held key can't pile up processes. It runs when Quick Settings opens and stock has no backlight. Still no polling.

### Known limits
- After a change with the monitor's own buttons, the first key press steps from the last level read, until Quick
  Settings is opened.
- With several monitors, one that starts answering late appears after a monitor change or the next sign-in.
- The brightness cycle key and the lock screen are stock.
- Opening Quick Settings while a hotplug detect is on its way, with another monitor already known, can overlap two reads of that
  monitor. Its level may then be stale until the next read.
- The keys skip a connected monitor that is turned off in GNOME Displays.

### Checks
- Unit tests: step math (ratio, both ends, from zero) and rescan (late monitor, one run at a time, nothing after destroy).
- Probe `ddcBrightness`: real key events step a fake display by 5% and show the OSD; after disable the key reaches stock.
- Live (user, after logout and login): the keys change the AW2725Q and show the OSD.
