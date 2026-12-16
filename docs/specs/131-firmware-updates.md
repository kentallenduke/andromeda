# 131 Firmware updates for connected devices

User request 2026-12-13: replicate ChromeOS's peripheral updates. The mockups were approved as they are the same day
("write spec 131 from the mockups as they are"), and the user wants it released with the next updates.
Mockups: [131-firmware-updates-mockups.html](131-firmware-updates-mockups.html) (IDs P, F, N and S below). Where this
spec and the mockups differ, the spec wins; the differences are listed at the end.

ChromeOS's system is a UI over **fwupd** and its catalog, the LVFS. Fedora ships the same service, so Andromeda adds
the UI and the notification rules and never writes firmware itself.

## What ChromeOS does (Chromium main, read 2026-12-13)

- Settings › About ChromeOS › Firmware updates. Installing is always started by the user.
- Internal devices are ignored (`fwupd_client.cc`), except on ChromeOS Flex.
- Only an update with urgency critical notifies, once per device and session (`firmware_update_manager.cc`,
  `ShowNotificationIfRequired`). Everything else waits in Settings.
- The catalog is refreshed at most every 24 hours. It offers the first release that fwupd returns.

## What Fedora already does (GNOME Software 51.1, fwupd 2.1.10)

- GNOME Software lists firmware and refreshes the catalog. It never installs firmware by itself
  (`GS_APP_QUIRK_DO_NOT_AUTO_UPDATE`). At most daily it can post "Critical Updates Ready to Install" or "Critical
  Updates Available to Download" for all software together, without naming a device.
- Fedora leaves `fwupd-refresh.timer` off, so without GNOME Software nothing refreshes the catalog.
- polkit lets the active user install signed firmware without a password. For anything else fwupd asks through polkit.

## Scope

- **In:** external devices, the page, the install dialog, the critical notification.
- **Out:** BIOS, storage, Secure Boot and other internal firmware (a row opens GNOME Software), downgrades,
  reinstalls, automatic installs, unsigned files, changing fwupd's remotes or configuration.

### Which devices count

A device is shown when all of these hold:

1. It has a name and an ID.
2. Flag `INTERNAL` (bit 0) is off.
3. Flags `NEEDS_REBOOT` (bit 8) and `NEEDS_SHUTDOWN` (bit 17) are off. ChromeOS doesn't need this rule, but on a PC
   fwupd lists "SBAT", a Secure Boot entry, as a non-internal device.
4. Flag `SUPPORTED` (bit 5) is on: the catalog knows the device.
5. Flag `UPDATABLE` (bit 1) is on, or the device reports a problem (see S3).

On the user's laptop today this gives an empty list: its webcam and touchscreen are not in the catalog. That is state
S2, and it is correct.

The flags are 64-bit. On D-Bus, test bits with division or `BigInt`, not `&`. In `gi://Fwupd`, enum values above bit 31
read as 0 in GJS, so don't use `EMULATED` or `UPDATABLE_HIDDEN`.

The update offered is the first release of `GetUpgrades`. "No upgrades" arrives as an **error**, `NothingToDo` or
`NotSupported`; both mean up to date. `NothingToDo` from `GetDevices` means the device list is empty. The About row
is shown, the page shows S2, and the Shell withdraws its notification and stores the finished check.

## When it is off

The About row is not created, nothing is posted and nothing is logged above debug level when fwupd isn't installed, is
masked, or doesn't answer `GetDevices` within 10 s (60 s for the background check). The same goes for the page when the `Fwupd` 2.0 typelib is missing
(Ubuntu packages it separately): import it dynamically, in `lib/firmwarePreferences.js` only.

## A. About row (P1)

- Its own group between Updates and Details. Icon `application-x-firmware-symbolic`, title "Firmware updates", a count
  badge while updates are available, and `go-next-symbolic`. Activating it opens the page.
- The group stays hidden until the first `GetDevices` answer.
- Subtitle, one string each:
  - checking: "Checking…"
  - one critical update: `1 critical update for ${name}`
  - more: `${count} critical updates`
  - none critical: "1 update available" or `${count} updates available`
  - nothing to do: "Up to date"
  - no device counts: "No supported devices"
  - failed: "Couldn't check for updates"

## B. The page (P2, S1 to S4)

A subpage with a back button, in the Settings window's content pane. `settings/window.js` has only a stack there, so
put the content view in an `Adw.NavigationView` as its root page and push this page on it. Back, Escape and choosing
another sidebar page leave it. It must also work with the sidebar collapsed (width 360).

From top to bottom:

1. "Updates come from the makers of your devices.", the last check time ("Checked today at 9:12 AM", formatted like the
   Updates group), and **Check Now**.
2. **Updates available**, critical first, then by name. One expander row per device: the icon fwupd names (fallback
   `media-removable-symbolic`), the name, a "Critical" tag, `${vendor} · ${current} → ${next}`, and **Update**.
   Only the first critical row's button is accented. Expanded: `What's new in ${next}` and the release notes. The first
   critical row starts expanded. `Adw.ExpanderRow` has no slot beside its title, so the tag sits before **Update**.
3. **Up to date:** `${vendor} · ${version}`, no button.
4. **This computer:** "System firmware", "BIOS, storage and Secure Boot updates are in Software", **Open Software**
   (`gnome-software --mode=updates`). Hidden when `org.gnome.Software.desktop` isn't installed.

Leave out the vendor or version, with its separator, when fwupd has none. A group without rows is hidden. Names and
notes come from outside: never as markup. Release notes are AppStream `<p>`, `<ul>`, `<ol>` and `<li>`; a pure function
turns them into paragraphs and bullets and drops every other tag.

**Opening the page** lists devices at once, then refreshes the catalog if an enabled download remote is older than
24 h or has a future modification time, as long as the connection isn't metered. fwupd uses `UINT64_MAX` when it has
never downloaded the catalog. **Check Now** always refreshes. `DeviceAdded`, `DeviceRemoved` and `DeviceChanged`
update the list, collected over 500 ms, and not while an install runs.

**States**

| ID | When | Shows |
|---|---|---|
| S1 | Nothing to update | Groups 1, 3 and 4 |
| S2 | No device counts | "No supported devices", "Connect a device to check it. Not every maker offers firmware updates for Linux.", Check Now |
| S3 | The computer's battery is too low (`SYSTEM_POWER_TOO_LOW`) | Banner `Plug in your computer to install updates. The battery needs to be above ${threshold}%.`, every Update button off |
| S4 | No network | Banner `You're offline. This list is from ${time}.`, every Update button off |

A problem with one device turns off that button only, and its subtitle says why: `Charge this device to ${threshold}% or
more first.` (`POWER_TOO_LOW`), "Plug in your computer to install this update." (`REQUIRE_AC_POWER`), otherwise
"Can't be updated right now." The thresholds come from fwupd. fwupd checks the battery again when it installs.

## C. Installing (F1 to F5)

One `Adw.Dialog`, 340 wide, whose content changes with the step. All calls go through `Fwupd.Client`, asynchronously.
Set the feature flags `REQUESTS | REQUESTS_NON_GENERIC | SHOW_PROBLEMS` after connecting so fwupd includes upgrades
for devices with problems or non-generic requests.

1. **F1 Confirm.** `Update ${name}?`, Cancel and Update. The text warns before the device stops working, which matters
   most for the mouse or keyboard in use:
   - default: "It stops working until the update finishes. Keep it plugged in and your computer on."
   - with `USABLE_DURING_UPDATE` (bit 29): "You can keep using it during the update. Keep it plugged in and your
     computer on."
2. **F2 Updating.** `install_release_async` with no install flags. The title, "Don't unplug it or turn off your
   computer.", a progress bar and a label from fwupd's status: Downloading, Installing (write, erase), Checking
   (verify), Restarting the device, Waiting for permission. The bar pulses while fwupd gives no percentage and never
   moves back within one label.
3. **F3 Reconnect.** Shown for fwupd's `device-request` signal, only for this device. For `REMOVE_REPLUG`,
   `REPLUG_INSTALL` and `REPLUG_POWER`: "Reconnect your device" and `Unplug ${name}, then plug it back in to finish the
   update.` Any other request: "Your device needs you" with fwupd's own message as plain text. The next status change
   returns to F2. A request of kind `POST` appears in F4 instead of its text.
4. **F4 Done.** "Update installed", `${name} now has version ${next}.`, Done. The list reloads.
5. **F5 Failed.** "The update didn't finish", "Unplug the device, plug it back in and try again.", Copy details (name,
   versions, fwupd's error), Close and Try again. Try again reloads the devices and starts the install directly only
   when the device ID and offered version still match. A changed version or a new ID with exactly one GUID match
   returns to F1. With no matching device or multiple GUID matches and no matching ID, stay in F5. Own texts: no
   network "Check your connection and try again."; low battery, the S3 texts. Dismissing the polkit prompt is not a
   failure: back to F1.

**polkit.** fwupd decides whether a password is needed and asks for it itself. Andromeda adds no helper command, no
polkit rule and no other way around it.

**Closing the window.** During F2 and F3 the dialog and the window don't close; a close request shows the toast "Wait
for the update to finish". The app also inhibits logout and suspend. If the process ends anyway, an update fwupd is
already writing still finishes, because the daemon owns it (fwupd 2.1.10 only marks the client as gone; only a
reconnect request then fails). When the page opens while fwupd is busy with a listed device, it shows F2 for that
device from the daemon's `Status` and `Percentage`, and reloads when the daemon is idle.

One install at a time. The other Update buttons are off meanwhile.

## D. Critical notification (N1)

`features/firmwareUpdates.js`, modes `user` and `unlock-dialog`. It **reads only**: plain Gio D-Bus, no `gi://Fwupd`
in the Shell (it pulls in libcurl), and never `Install`.

**When it checks**

- 60 s after sign-in, then when `firmware-last-check` is 24 h old. One timer to the due time, re-armed on resume from
  suspend and on unlock, and then never sooner than 60 s, so the network is back first. Never while locked. A page
  check re-arms the daily timer. The Shell still runs its sign-in check so it can post the notification.
- 10 s after the last `DeviceAdded`, `DeviceRemoved` or `DeviceChanged`, at most once every 5 minutes, and not for
  signals during its own check. The subscription must not start the daemon. This also clears the notification after an
  install from Andromeda Settings or GNOME Software.
- If the first `Status` read fails, wait until the next daily check. A device signal can still trigger a retry after
  any later failure. There is no polling for devices plugged in while the daemon isn't running.

**What it does**

1. Read `Status`. If idle, call `SetFeatureFlags` with `REQUESTS | REQUESTS_NON_GENERIC | SHOW_PROBLEMS` before
   reading the catalog or devices. Set them on each check because the daemon can restart.
2. If an enabled download remote is over 24 h old or has a future modification time, the network is up and it isn't
   metered, run `fwupdmgr refresh --no-remote-check --json` with no terminal input. If `GetRemotes` or refresh fails,
   log at debug level and use the current catalog.
3. `GetDevices`, the rules above, then `GetUpgrades` for each device, one at a time. Skip devices that return
   `NotFound` from `GetUpgrades`.
4. Keep updates with `Urgency` 4 (critical) whose `${component}:${version}` isn't in `firmware-update-notified`. The
   component is the release's AppStream ID, or the device ID without one.
5. Post one notification, then store those entries (the newest 50).

**The notification**

- Source "Devices"; the device's icon; urgency `NORMAL`, so Do Not Disturb holds it back; privacy scope `SYSTEM`; it
  stays in the tray.
- One device: "Critical firmware update", `Version ${next} is available for your ${name}.`
  More: "Critical firmware updates", `Updates are available for ${count} of your devices.`
- **View update**, and a click on the card, set `prefs-initial-page` to `about/firmware-updates` and open Settings. It
  never starts an install.
- It is withdrawn when a check finds no critical update any more.

**GNOME Software.** Don't post while GNOME Software's own critical notification is in the tray: the source with app ID
`org.gnome.Software`, notification `updates-available`, and a title equal to one of its two critical titles translated
with the `gnome-software` gettext domain (the same ID is used for ordinary updates). Don't store the entries then, so a
later check can still post. Never remove GNOME Software's notification; it can cover other updates. If it arrives after
ours, both can show.

## Settings, search and files

| Key | Type | Default | Use |
|---|---|---|---|
| `firmware-updates-enabled` | b | `true` | The notification feature. No row; add it to "Simpler preferences" |
| `firmware-last-check` | x | `0` | Unix time of the last finished check, from the Shell or the page |
| `firmware-update-notified` | as | `[]` | `${component}:${version}` already announced |

The last two are state: resetting all settings treats them like `last-run-version`.

Search entry `firmware-updates` on About, title "Firmware updates", keywords fwupd, lvfs, dock, headset, mouse,
keyboard, receiver, device update. It opens the page itself.

- `lib/firmwareUpdates.js`: pure logic only. Device rules, sorting, texts, release notes, catalog age, notification
  decision, status labels.
- `lib/firmwarePreferences.js`: the row, page, dialog and `Fwupd.Client`. `prefsPages.js` only adds the group and
  destroys it with the Updates group.
- `features/firmwareUpdates.js`: part D.
- RPM: `Recommends: fwupd`, not a requirement.

## Tests

**No test may touch a real device.** `tools/fake-fwupd.py` is a fake `org.freedesktop.fwupd` on a private system bus,
like `tools/fake-bluez.py`. Tests and the probe refuse to run unless `DBUS_SYSTEM_BUS_ADDRESS` names that bus. Its
release comes from a local directory remote, so nothing is downloaded. `fwupd-tests` and its fake device change the
whole system and belong in a VM.

- **Unit, `tools/firmware-updates-test.js`:** each device rule, including SBAT, internal, unsupported and flags above
  bit 32; both "no upgrades" errors; sorting; every subtitle with 0, 1 and 2 updates; missing vendor and version; notes
  with nested lists, entities and markup in a name; catalog age; notified entries, the 50 limit and a newer version of
  an announced update; the GNOME Software rule with an ordinary and a critical title.
- **Page, against the fake:** P2 and S1 to S4; F1 to F5; a replug request for this and for another device; a dismissed
  polkit prompt; a refused close during F2; opening the page during an install; a device unplugged before Update; no
  fwupd and a masked fwupd give no row and no warning.
- **Probe step `firmwareUpdates`** (own block in `coverage.json`): the notification for one and two critical updates;
  none for high urgency; none twice; none beside GNOME Software's; withdrawn after the update; View update opens the
  page; nothing left after disable(). Shots of N1 in both schemes at scales 1, 1.6666667 and 2 and with Large Text.
- **Right to left:** the page and dialog mirror; version strings keep their order.
- **User check after release:** About on the laptop shows "No supported devices" and the page opens. A real update can
  only be checked when one is offered for a device the user owns.

2026-12-13: while fwupd is busy, the check tries again every 60 s. Search hides the page when `fwupdmgr` is not installed.

2026-12-13: the `firmwareUpdates` probe step gives only the feature and the Settings window the private system bus. The Shell
keeps its normal one, because it needs logind to start.

## Differences from the mockups

- Buttons say "Check Now", like the Updates group.
- F1 has a second text for devices that keep working, and F2's label follows fwupd's status.
- F3 has a second form for requests other than reconnecting.
- Per-device problems and the case without fwupd weren't drawn.
- The mockup's installed version 1.1.0 is made up, and its dark Settings colors are estimates. The app uses the real
  theme colors.
