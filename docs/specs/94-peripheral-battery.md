# Spec 94: Peripheral batteries (low-battery alerts, Quick Settings row, Logi Bolt)

Status: spec (2026-11-29). User decisions, 2026-11-29: read Logi Bolt devices directly; show
peripheral batteries in a Quick Settings row and keep the Bluetooth page's "Active, N% battery"
subtitle; warn at 15% and again at 5% and play the low-battery and battery-critical sounds.

Like ChromeOS's peripheral battery notifications (Chromium `ash/system/power/peripheral_battery_notifier.cc`):
a wireless mouse, keyboard, headset, game controller or stylus warns when it runs low, and you can
see each one's charge without opening Settings.

## Why it's needed (desktop gmktek-evo-x2, 2026-11-29)
- The Logitech X2 SUPERSTRIKE mouse (Lightspeed receiver 046d:c54d, kernel `logitech-djreceiver` +
  `logitech-hidpp-device`) is in UPower as `battery_hidpp_battery_0`, kind mouse, 53%. Andromeda
  shows it only in the Battery desktop widget, and with a battery glyph instead of a mouse, because
  UPower's `IconName` for it is `battery-good-symbolic`.
- The keyboard is on a Logi Bolt receiver (046d:c548). Kernel 7.3.4's `hid-logitech-dj` has no
  alias for c548, so all three interfaces bind to `hid-generic`. The kernel creates no power supply,
  and UPower and gsd-power never see the keyboard.
- gsd-power does post "Mouse battery low"-style notifications from UPower's warning level, with its
  own threshold and its own sound, so once Andromeda warns they would double up.

## A. One list of peripheral batteries
`lib/batteryModel.js` gains `peripherals`: every battery that is not the system's own, from two
sources, merged into one list.
1. **UPower devices** (already enumerated): every present device whose `Type` is not 1 (line power),
   2 (battery) or 3 (UPS) and whose `PowerSupply` is false (add `PowerSupply`, `Serial`,
   `BatteryLevel` and `WarningLevel` to the proxy XML). BlueZ batteries (headsets, BLE mice and
   keyboards) already reach UPower through BlueZ's `Battery1`, so there's no separate BlueZ reader.
   UPower's known coarse `BatteryLevel` values (3 low, 4 critical, 6 normal, 7 high, 8 full) mark
   a device `coarse` even when UPower fills in an approximate `Percentage`. The UI shows a level
   label such as "Low". When `Percentage` is 0, use low = 15, critical = 5, normal = 55,
   high = 80 or full = 100 for the internal percentage.
2. **HID++ over hidraw** (part B) for receivers the kernel doesn't drive.

Each entry: `{id, kind, name, model, serial, percentage, coarse, charging, source}`. UPower supplies
`batteryLevel` from `BatteryLevel` and `warning` from `WarningLevel`. Level-only HID++ Battery Status
readings also supply `batteryLevel`. `kind` is one of mouse, keyboard, headset, headphones, speaker,
gamepad, pen, touchpad, tablet, phone, other, from the UPower `Type` enum (UpDeviceKind: 5 mouse,
6 keyboard, 17 headset, 19 headphones, 18 speakers and 21 other
audio = speaker, 12 gaming input, 13 pen, 14 touchpad, 10 tablet, 8 phone; anything else is other;
check the numbers against UPower's `up-types.h`) or from the HID++ device kind.
`name` is the UPower `Model`, or the HID++ device name, or the kind's label ("Mouse").
The `devices` getter that the Battery widget uses keeps the system battery first and then lists
`peripherals`, so the widget shows the Bolt keyboard too.

**Device icons:** peripherals always use a kind icon, never UPower's battery `IconName`:
`input-mouse-symbolic`, `input-keyboard-symbolic`, `audio-headset-symbolic`,
`audio-headphones-symbolic`, `audio-speakers-symbolic`, `input-gaming-symbolic`,
`input-tablet-symbolic` (pen, tablet), `input-touchpad-symbolic`, `phone-symbolic`,
`bluetooth-symbolic` (other). Check each name resolves in Adwaita with the shell's icon theme and
fall back to `battery-symbolic`. This also fixes the widget's battery glyph for the mouse.

**Duplicates:** the same device can show up twice, for example a Bolt device after a future kernel
starts driving c548 (UPower then lists `hidpp_battery_N`). The HID++ reader skips any receiver whose
hidraw parent is bound to a driver other than `hid-generic` (read `/sys/class/hidraw/hidrawN/device/driver`),
and the merge drops a HID++ entry whose name or serial matches a UPower entry.

## B. HID++ reader for Logi Bolt (`lib/hidppBattery.js`)
- Scope: Logi Bolt receivers (046d:c548) bound to `hid-generic`. Unifying and Lightspeed receivers
  are left to the kernel, which already feeds UPower.
- Find receivers from `/sys/class/hidraw/*/device/uevent` (`HID_ID=0003:0000046D:0000C548`), using
  the interface whose report descriptor has HID++ reports (vendor page 0xFF00, report IDs 0x10 short /
  0x11 long; it's the third interface, `:1.2`, on this machine). React to hotplug with a
  `Gio.FileMonitor` on `/dev` for `hidraw*` (no polling).
- Open `/dev/hidrawN` read-write without blocking the main loop (`Gio.File.open_readwrite_async`, or
  `GLib.open` with `O_NONBLOCK` wrapped in `Gio.UnixInputStream`/`Gio.UnixOutputStream`), keep one
  `read_bytes_async` pending, and write requests asynchronously. A failed open (no permission yet,
  `EACCES`) is a silent debug log and the reader stays off until hotplug or the next enable.
- Protocol facts (public: Linux `drivers/hid/hid-logitech-hidpp.c`, Solaar's documentation and
  `logitech_receiver` sources; take facts only, no copied code; Andromeda is GPL-3.0):
  - Receiver register reads (HID++ 1.0, device index 0xFF): pairing information register 0xB5,
    Bolt subregisters 0x50 + slot (device kind and wireless PID) and 0x60 + slot (name, in parts).
  - Per paired slot 1-6, HID++ 2.0 root feature 0x0000 `getFeature` for 0x1004 (Unified Battery,
    preferred), else 0x1000 (Battery Status), else 0x1001 (Battery Voltage, map voltage to percent
    with the kernel's table). Read the state of charge, level and charging status.
  - Use an Andromeda software ID nibble in every request and ignore replies with other software IDs,
    so Solaar or other HID++ clients on the same receiver don't confuse it.
  - Battery change events (0x1004 and 0x1000 broadcast with software ID 0) update the entry.
    For 0x1000, cache the device's GetBatteryCapability reply (function 1). Use percentages when
    it reports at least 10 levels and the mileage flag. Otherwise map status replies and broadcasts
    to coarse levels using the [Linux HID++ driver](https://github.com/torvalds/linux/blob/master/drivers/hid/hid-logitech-hidpp.c)
    thresholds: critical below 11, low below 30, OK below 81, full from 81 onward.
    The receiver's device connection notification (0x41) marks a slot connected or disconnected; on
    connect, re-read its battery. A slot that's asleep or out of range keeps its last reading and is
    marked `stale`: it stays listed but never triggers a notification on its own.
- Timeouts: each request gets a one-shot 2 s timeout; no repeating timers. Everything is torn down
  in `disable()` (streams closed, pending reads cancelled, monitor cancelled, timeouts removed).
- **Permissions:** a udev rule, `data/70-andromeda-logitech-bolt.rules`, gives the seat user access
  to the Bolt receiver's hidraw nodes only:
  `SUBSYSTEM=="hidraw", KERNEL=="hidraw*", ATTRS{idVendor}=="046d", ATTRS{idProduct}=="c548", TAG+="uaccess"`.
  Install it through `meson.build` to `udev_rulesdir` (from `udev` pkg-config `udevdir`, default
  `/usr/lib/udev/rules.d`), list it in `packaging/andromeda.spec` `%files`, and after install
  `install.sh` runs `sudo udevadm control --reload` and `sudo udevadm trigger --subsystem-match=hidraw --action=change`
  so a plugged-in receiver gets the ACL without a replug. This matches what Solaar's rule allows
  (HID++ to the receiver from the logged-in user's processes), limited to one product ID.

## C. Low-battery notifications (`features/peripheralBattery.js`)
- New feature `peripheral-battery`, modes `['user', 'unlock-dialog']`, key
  `peripheral-battery-enabled` (default true) with a prefs row "Low battery alerts for devices",
  subtitle "Mouse, keyboard, headphones and other wireless devices", on the page that holds the
  other battery or power rows (find it in `prefsPages.js`; settings search index too). Follow
  `features/driveHealth.js` for the source, notification and teardown pattern.
- Thresholds per device: **low** at <= 15%, **critical** at <= 5%. Each fires once per discharge.
  Low re-arms when the device charges or rises above 20%; critical re-arms above 10%. Going straight
  from above 15 to <= 5 posts only the critical one. A device first seen already at or below a
  threshold notifies once. For coarse readings, level low triggers the low alert and level critical
  triggers the critical alert, regardless of the approximate percentage. Normal or higher re-arms both.
  Stale HID++ readings and `charging` devices never notify.
- Alert state uses `<kind>:<serial>` when available. Without a serial, use
  `<kind>:<model>` if the model is unique among present devices of its kind, or the device ID
  otherwise. A disconnect leaves the discharge state intact across replug to the same key.
  Live notifications use the current device ID.
- Text (American English):
  - Low: title "{Kind} battery low" (Mouse, Keyboard, Headset, Headphones, Speaker, Controller, Pen,
    Touchpad, Tablet, Phone; "Device" for other), body "{name} is at {percentage}%. Charge it soon."
  - Critical: title "{Kind} battery critically low", body "{name} is at {percentage}%. Charge it now."
    Use the device's current percentage rounded to a whole number in both bodies.
  - Coarse devices: "{name} is low on battery." / "{name} is almost out of battery."
  - Icon: the kind icon from part A. Source name "Devices", one source for all peripherals.
- One notification per device: the critical one replaces that device's low one. It is withdrawn
  (destroyed) when the device starts charging, leaves, or the feature is disabled.
- Urgency: low NORMAL, critical HIGH. Do Not Disturb, Focus and fullscreen rules apply as for any
  notification.
- **Sounds:** low plays the theme's `battery-low`, critical plays `battery-caution`, once each,
  through the notification's own sound (`MessageTray.Sound`, so the stock path plays it when the
  banner shows and `lib/alertSounds.js` adds no second sound because `ownSound` is set). Verify this
  in Shell 51's `messageTray.js`: if a notification's own sound plays regardless of DND or
  fullscreen, gate it the way `notificationSoundsAllowed()` does. These are stock theme events; this
  is not a new Andromeda sound and adds no switch.
- **gsd-power duplicates:** while the feature is on, `features/notifications.js` drops gsd-power's
  peripheral battery notifications (source app `gnome-power-panel` / `org.gnome.SettingsDaemon.Power`
  / `gsd-power`, battery-low/caution/action icon, and a peripheral title in English or translated
  through the `gnome-settings-daemon` domain). System battery and UPS warnings stay in the tray.
- **gsd-power debounce:** Andromeda applies gsd-power's rule when a UPower peripheral first appears
  and whenever its `WarningLevel` changes. The table is keyed by serial, with one shared empty key
  for serial-less devices, and persists across feature disables. A stored level greater than or
  equal to the new level suppresses the gsd warning. Each new level above 1 replaces the stored
  value even if suppressed. Levels 0 and 1 leave the table intact. When allowed, level 3 plays
  `battery-low` and level 4 plays `battery-caution`. Action level 5 is silent for peripherals.
  Andromeda posts a silent banner immediately when gsd will sound, using critical if either gsd
  or the current discharge state is critical. Otherwise threshold alerts post immediately with
  Andromeda's sound. [gsd-power 51.1 source](https://github.com/GNOME/gnome-settings-daemon/blob/51.1/plugins/power/gsd-power-manager.c#L436-L463)

  Accepted limits

  - A gsd-power restart mid-session resets its table and can double the sound once per level.
  - A crossing while the feature is off can leave one silent or one extra silent banner.
  - `Percentage` and `WarningLevel` are assumed to arrive in one UPower update because `up-device.c`
    recomputes the warning synchronously. If they arrive separately, the critical sound doubles once.
  - The debounce rule is pinned to gsd-power 51.1.
  - Two identical serial-less devices plus a disconnect/reconnect sequence can alert twice in one discharge.
  - An HID++ 0x1000 capability timeout hides the device until its next 0x41 connect, when discovery retries.
  - An HID++ level-only device first seen while charging with an unknown level stays hidden until a level arrives.

## D. Quick Settings row
- A peripheral battery row in Quick Settings, directly above the bottom toolbar (the row with the
  system battery, Settings and power buttons), inside the same panel. Hidden when there are no
  peripherals; its space collapses then.
- Content: one chip per peripheral, up to 4 (most recently connected first; beyond 4, the rest
  are left out and stay in the Battery widget). Chip: kind icon 16 px + percentage label 13 px 500
  ("53%", or "Low" / "Critical" / "OK" / "Full" for coarse devices), 28 tall, horizontal padding 10,
  radius 14, 8 between chips, fill = tile color, ink = popupInk. At or below 15%, or at a coarse low
  or critical level, the label and icon use the error color role from `features/dynamicColor.js`.
  A charging device adds a small bolt (`battery-charging-symbolic` 12 px) after the label. A stale
  HID++ reading shows the last value at 60% opacity.
- Accessible name per chip: "{name}: 53% battery" (", charging"); tooltip-free.
- The viewport stays within the row width and scrolls horizontally when the chips overflow. An edge
  fade indicates more chips in that direction. Moving keyboard focus to a chip scrolls it into view.
- Clicking a chip opens GNOME Settings' Power panel (it lists device batteries), through the same
  `launch-panel` helper the toolbar uses, closing Quick Settings first. Not reactive on the lock screen.
- Updates live from `batteryModel` (`ref()`); build and destroy it with the toolbar in
  `features/quickSettings.js`, without restyling from allocation, and keep all sizes in CSS
  (logical px) so it holds at scale 1, 1.667 and 2 and with Large Text.
- The Bluetooth details page keeps its "Active, N% battery" subtitle (`features/qsDetails.js`), unchanged.

### Rev 1 (2026-11-29): the chips sit in the toolbar
User, 2026-11-29: the chip row above the toolbar looked strange. It put the least important
information in the panel's top corner and added a row, while the toolbar below it was empty between
Settings and the power button. Rev 1 replaces the first and fifth bullets above (the row's place
and the viewport's width); everything else in part D holds.
- The chip strip is a child of the toolbar row, right after the Settings button and before the
  spacers that push the power button to the end: battery, Edit tiles, Settings, chips, space, power.
  There is no row of its own any more, so the panel is as tall with chips as without.
- The first chip starts 8 px after the Settings button (4 px toolbar spacing + 4 px margin on the
  strip). Chips are centered vertically in the 36 px toolbar row and keep their look, order, cap of
  4, states, click target and accessible names.
- The strip takes its natural width while it fits. When the toolbar is full it shrinks to the space
  between Settings and the power button and scrolls horizontally with the same edge fade and
  scroll-into-view on keyboard focus. Edit tiles, Settings, the system battery and the power button
  never move or shrink because of the chips.
- With no peripherals the strip is hidden and the toolbar is exactly as it was before spec 94.
- Revealing chips that don't fit (user, 2026-11-29): a touchpad or touch swipe scrolls the strip
  sideways, as before, and a mouse wheel over the strip now scrolls it too (wheel down moves toward
  the later chips, 200 ms ease through `lib/smoothScroll.js`). When every chip fits, the wheel event
  passes through untouched. There is no scroll button: it would take 28 px from a strip that has
  107 px on a laptop.
- Accepted limit: the toolbar is 344 px wide. Without a system battery two chips fit and a third
  starts to scroll. With the system battery shown (laptops) 107 px are left for the strip and two
  chips need 146 (probe, 2026-11-29), so one chip fits and the second shows its icon under the
  edge fade until it is scrolled into view.

## E. Tests and probe
- Unit tests (`tools/`, registered in `tools/run-unit-tests.sh`): the UPower-to-peripheral mapping
  (kinds, coarse levels, power-supply exclusion, icons), the merge/dedupe, the HID++ codec (request
  bytes, reply parsing for 0x1004 / 0x1000 / 0x1001, software-ID filtering, 0x41 connect events,
  pairing-name parsing) against recorded byte strings, the threshold state machine (once per
  discharge, re-arm, critical replaces low, coarse, stale, charging), and the gsd-power duplicate predicate.
- Probe: a `peripheralBattery` step with fake peripherals injected into the model (no hidraw):
  a mouse at 14% posts one "Mouse battery low" notification, 4% replaces it with the critical one,
  charging withdraws it; the QS row shows the chips; screenshots at scale 1, 1.667 and 2. Add the
  step and files to `tools/probe/coverage.json`.
- Live check on the desktop after the udev rule is installed: the Bolt keyboard appears in the QS row
  and the Battery widget with its real charge.

## Rev — Keep the focused chip in view (2026-12-07)

Focusing a charging chip at the end of an overflowing strip could leave its trailing edge clipped.
Compare both chip edges with the horizontal viewport in the scroll direction and move the adjustment
only as far as needed. When space is tight, give the chip priority over the fade padding.
