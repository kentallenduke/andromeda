# 79. GDM required

User decision 2026-11-21, after a nested hardware-compatibility test: Andromeda requires GDM.
The package can't be installed without it, and Andromeda turns itself off in a session that
didn't start from GDM.

## Why

GNOME Shell creates its lock screen (`Main.screenShield`) only when
`LoginManager.canLock()` is true: systemd is present and `org.gnome.DisplayManager` answers on
the system bus with `Version` >= 3.5.91. With LightDM, SDDM, startx or any other display
manager, GNOME has no lock screen at all (it shows "Screen Lock disabled: Screen Locking
requires the GNOME display manager"), and `Main.screenShield` is `null`.

Andromeda's lock screen, lock blank, unlock animation, Keep awake and parts of other features
are built on that shield. In such a session `features/keepDisplayOn.js` throws in `enable()`
(the feature and its tile disappear) and `features/lockScreen.js` stops at
`new LockBlank(Main.screenShield)`. Rather than ship a half-working desktop without a lock
screen, Andromeda requires GDM.

## Install time

`packaging/andromeda.spec` adds `Requires:       gdm` next to the other runtime requirements.
DNF then refuses to install Andromeda without GDM and pulls it in where it can.

## Run time

GDM can be installed but not in use (the user switched the display manager). Andromeda checks
the running session through the gate it already has for GNOME and package requirements:

- `lib/compatibility.js` exports `gdmRunning()`. It does what `canLock()` asks the system bus:
  a synchronous `org.freedesktop.DBus.Properties.Get('org.gnome.DisplayManager.Manager',
  'Version')` on `org.gnome.DisplayManager` at `/org/gnome/DisplayManager/Manager`, with a
  2000 ms timeout instead of stock's unbounded one. It returns true when the call succeeds and
  the version is at least 3.5.91; any error returns false. It never imports Shell modules (the
  file is loaded by GJS unit tests).
- `runChecks()` takes the result as an injectable option (default `gdmRunning`) and reports
  `blocked.displayManager`. In session mode `gdm` (Andromeda running as the greeter) the check
  is skipped and passes. `ANDROMEDA_PRETEND=no-gdm` (parsed by `parsePretend()` like the
  existing flags) makes it fail, for tests and demos.
- `runChecks()` adds a row `Login manager` to its rows: `ok` with subtitle `GDM` when it passes,
  `error` with subtitle `GDM isn't the login manager` when it fails.
- `hardRequirementsMet()` also requires `!blocked.displayManager`.
- `extension.js` then shows the existing "Andromeda is turned off" notification and enables
  nothing. Its body adds, after the GNOME and package sentences:
  `Andromeda needs GDM as the login manager, because GNOME's lock screen only works with GDM.`
  No feature is enabled, so no code path reaches a null `Main.screenShield`; features keep
  their current assumption.
- Setup's check page (`setup/setupDialog.js`) treats `blocked.displayManager` like the other two
  blockers: setup can't continue, the resume page logic counts it, and the note reads
  `Setup can't continue unless GDM is the login manager.` (combined notes follow the existing
  pattern for GNOME + packages).

## Not in scope

- The NaN `translation_x` CRITICAL in `features/notifications.js` `_positionBanner()` when a
  banner is up during enable: separate fix.
- Null guards for `Main.screenShield` inside features: not needed while the gate holds.

## Tests

- Unit (GJS): `runChecks()` with the injected check false sets `blocked.displayManager`, adds the
  error row and makes `hardRequirementsMet()` false; true keeps today's results; session mode
  `gdm` passes regardless; `parsePretend('no-gdm')`. Setup's check-page test covers the new
  blocker and note. Existing tests that build `runChecks()` results get the new field.
- `gdmRunning()` against a private bus: true with a fake `org.gnome.DisplayManager` answering
  `Version` `49.0`, false with no owner, false with `3.4.0`.
- Probe and nested shells use the real system bus, where GDM runs, so they are unchanged.
- `glib-compile-schemas --strict --dry-run schemas/` unchanged (no new keys).
