# 135 — Charge to 100% once, last sleep and restart to firmware settings

User (2026-12-15), from a list of ideas after reading the Omarchy 4.6 release notes: "lets add this to v45". The ideas: "Charge to 100%
once" and the battery used during the last sleep, and holding Alt to turn Restart into "Restart to firmware settings".

No code is taken from Omarchy. "Restart to previous version" belongs to the OS, not here.

## Battery rows
On the **Power Mode** page in Quick Settings, under the profiles. No page or tile of their own, and no key with a row in Settings.

| Row | Shown when |
|---|---|
| Switch "Charge to 100% once" | A system battery supports UPower's charge limit, and the limit is on or lifted by this switch |
| Text "Last sleep: 3% used in 7 h 20 min" | The last sleep was measured |

Computers without a battery, and ones without power profiles (no Power Mode tile), show nothing new.

### Charge to 100% once
GNOME Settings has the limit itself ("Preserve Battery Health"). The switch calls UPower's `EnableChargeThreshold(false)` on each
system battery that has `ChargeThresholdSupported`. polkit lets the active session do it without a password.

Andromeda turns the limit back on when:
- the battery reports fully charged, or 100%, while plugged in;
- the charger has been away for 10 s. A dock that drops power for a moment doesn't count;
- the switch is turned off;
- Andromeda is turned off.

If the limit comes back some other way (GNOME Settings), the switch turns itself off and nothing else happens.

`battery-charge-once` keeps the state, so a battery that fills up or is unplugged after a sign-out gets its limit back at the next
sign-in. Reset Andromeda settings leaves the key alone. If UPower refuses to lift the limit, nothing changes. If it refuses to bring
the limit back, Andromeda tries again every 5 minutes, and at the next sign-in.

Known limit: with two batteries, if UPower accepts for one and refuses for the other, Andromeda takes it as a change made in Settings and
stops tracking the second battery.

Known limits, all rare: an unplug reported while UPower still answers the switch counts only at the next battery update. A refusal when the
user turns the switch off by hand isn't retried until the battery is full or unplugged; the switch stays on. Changing `logout-prompt`
while the power menu is open takes effect the next time it opens.

Known limit: the key belongs to the user who flipped the switch. If that user signs out before the battery is full and somebody else
uses the laptop, the limit stays off until the first user signs in again or anyone turns it on in GNOME Settings.

### Last sleep
The level and time are read when logind announces the sleep, and again 10 s after the wake, because UPower reads the battery again
then. Nothing is shown for a sleep on external power at either end, or one that gained charge. Sleeps under 10 minutes are ignored and
leave the previous result. Under 1% reads "less than 1% used". The result is not saved.

## Restart to firmware settings
While the power menu in Quick Settings is open, holding Alt changes **Restart** to **Restart to firmware settings**. Letting go, or closing the
menu, changes it back. Click, Enter and Space all work with Alt held. Only in the user session, and only if logind's
`CanRebootToFirmwareSetup` says `yes` (UEFI, and no password needed), and GNOME's `logout-prompt` is on: without it no dialog opens.

It opens the usual Restart dialog, titled "Restart to firmware settings?", with the same countdown, apps list and buttons.
Holding Alt in that dialog still offers GNOME's Boot Options, which wins if it is clicked.

`SetRebootToFirmwareSetup(true)` follows the boot menu's path through the exit (spec 14):

| When | Result |
|---|---|
| Dialog open, or apps block the exit | Nothing is sent. "Restart anyway" and the automatic continue keep the request |
| Confirmed, before stock's restart signal | `true` is sent, and the restart waits for the reply |
| logind refuses | The exit is canceled. No plain restart instead |
| The restart is refused or taken back after that | `false` is sent |
| Canceled while logind answers, or stock's confirm fails after it | `false` is sent |
| Cancel, or the dialog is closed | The request is dropped. The next restart is an ordinary one |
| gnome-session closes the dialog after the confirmation | The confirmed restart still goes to firmware settings |
| Andromeda is turned off or reloaded with the dialog open | The request is dropped |
| No dialog opens within 10 s | The request expires |

Known limit: with Andromeda's end-session dialog off, the dialog keeps GNOME's own "Restart" title. The request works the same.

## Files
`lib/batteryCare.js` (logic, no shell imports), `features/batteryCare.js` (feature `battery-care`, always on, also while locked),
`features/qsDetails.js` `_batteryCare()`, `features/quickSettings.js` (power menu), `lib/sessionExit.js`, `features/endSessionDialog.js`.

## Checks
`gjs -m tools/battery-care-test.js`, `tools/session-exit-test.js` (firmware x every outcome), `tools/qs-details-input-test.js`, and the
probe step `powerExtras`, which replaces every restart call. `tools/fake-hardware.py` has a charge limit on its batteries.

By hand: the charge limit and the sleep line need a laptop. The restart needs a real restart, once confirmed and once canceled.
