# 146: Two update pills

User request (2026-12-17): "split updates into two top bar pills: update andromeda, and update the OS". The user picked
full labels ("Update Andromeda", "Update Fedora"). Extends spec 95, which stays the reference for the Andromeda side.
Mockups: https://claude.ai/artifact/NLwnTpFwAHCgj5xe7pkQoi (short labels, board 7, are declined).
Choices marked *(F)* were settled by Fable on 2026-12-17 while the user was away; the user can revise them.

## What the spike found (Fedora 45 VM, dnf5daemon 5.4.10, GNOME Software 51.1)

- From the user's session and with no password (wheel, local, active): list updates, prepare an offline update, schedule it,
  un-schedule it. A full offline install of 682 packages worked.
- GNOME Software's downloads and ours are the same thing: one state file, one package folder. `Offline.get_status` shows an
  update GNOME Software prepared, so the pill can go straight to "Restart to update".
- Download progress arrives as signals on the session that started the download.
- **Cancel doesn't work in dnf5daemon.** `Goal.cancel` waits on the mutex the running download holds and answers after the
  download ends. `close_session` waits too. PackageKit's Cancel also took 53 s. So there is no Cancel button *(F)*.
- A failed offline update leaves the system unchanged and the status `transaction-incomplete`. Preparing again downloads only
  what is missing or broken.
- `org.gnome.SessionManager.Reboot` returns an error when the user cancels the restart dialog.

Backend: dnf5daemon only *(F)*. No PackageKit fallback in v54: it has its own storage and wasn't tested end to end.

## Where the Fedora pill exists

All of: user session (not the lock or login screen); `os-updates-enabled` is on; `/run/ostree-booted` is absent;
`org.rpm.dnf.v0` is in the system bus's `ListActivatableNames` (that call doesn't start the daemon). It doesn't depend on spec 95's
receive gate, so it also works when Andromeda runs from a git checkout. Off stops checks and the file monitor, not only the pill *(F)*.

OS name: `GLib.get_os_info('NAME')` ("Fedora Linux"), fallback "System". Short name: without a trailing " Linux" ("Fedora").
Below, "Fedora" and "Fedora Linux" stand for these.

## Pills and cards

Order in the top bar, left to right: Update Andromeda, Update Fedora, Quick Settings. Both are the spec 95 chip, with the same arrival,
leave, width ease, icons and card. Only one card is open at a time: opening one closes the other.

Andromeda: `available` chip label "Update" becomes **"Update Andromeda"**. Nothing else in its view changes.

| State | Pill (icon) | Accessible name | Meta / title / body | Actions |
|---|---|---|---|---|
| available | Update Fedora (`folder-download-symbolic`) | Fedora updates available | Fedora Linux / Update available / "295 updates, including 26 security fixes." | Details, Later, **Update** |
| available, metered | same | same | body adds " This connection is metered, and the download is 1.7 GB." | Details, Later, **Update Anyway** |
| downloading | spinner, "Fedora 34%", width reserved for "Fedora 100%" | Downloading Fedora updates, 34 percent | Fedora Linux / Downloading updates / "You can keep using your computer." + progress squiggle | none *(F)* |
| ready | Restart to update (`system-reboot-symbolic`) | Fedora updates ready, restart to update | Fedora Linux / Ready to install / "Your computer restarts to install 281 updates. Save your work first." | Later, **Restart** |
| ready, and Andromeda is installed and waits for a log-out | Restart to update | Fedora and Andromeda updates ready, restart to update | Fedora Linux and Andromeda / Ready to install / "One restart finishes both updates. Save your work first." | Later, **Restart** |
| ready, and Andromeda is downloading, building or installing | Restart to update | as ready | Fedora Linux / Ready to install / "Andromeda is updating. You can restart when it's done." | Later |
| download failed | Fedora update failed (`dialog-error-symbolic`) | Fedora update failed | Fedora Linux / Update failed / "The download didn't finish. You can try again now." | x, Details, **Try Again** |
| install failed | same | same | Fedora Linux / Update failed / "The update didn't finish. You can try again now." *(F)* | x, Details, **Try Again** |

Strings are whole template literals. Counts use "1 update" / "2 updates", "1 security fix" / "2 security fixes"; no security updates:
"295 updates."; an unknown ready count: "Your computer restarts to install updates. Save your work first.". Size: `GLib.format_size`.
An action row with no buttons takes no space. If GNOME Software's desktop file is missing, Details is left out.

- **Combined restart** *(F)*: while the Fedora pill shows `ready`, Andromeda's "Log out to finish" pill hides. Later on the combined card
  snoozes only Fedora, so "Log out to finish" comes back.
- **Later** *(F)*: on `available` and on `ready`, hides the Fedora pill for 24 hours or until the next sign-in, whichever comes first. It's a
  stored end time, not the package set, which changes daily. It survives a screen lock.
- **x** on a failure hides that failure (key: the state file's modification time for an install, the time for a download) and also snoozes
  like Later, so "Update Fedora" doesn't take its place at once. Keep the dismissed install failure across sign-ins.
- **Details** activates the `set-mode` action of `org.gnome.Software` (object `/org/gnome/Software`, `org.freedesktop.Application.ActivateAction`)
  with `'updates'`.

## Which state wins

1. Our own download is running: `downloading`.
2. `status` is `transaction-incomplete` and not dismissed, or our last download failed and isn't dismissed: `failed`.
3. `status` is `download-complete` or `ready`, `cmd_line` is `dnf5daemon-server` and `target_releasever` equals `system_releasever`
   *(F; leaves out version upgrades and command-line offline jobs)*: `ready`. Newer packages don't turn it back into `available`.
4. The last check found at least one update, and no other offline job is prepared (see 3): `available`.
5. Otherwise no pill. `download-incomplete` that isn't ours counts as "not prepared".

**Someone else is downloading.** Measured: two overlapping downloads into the shared folder end with one of them failing ("Signature
verification failed"), while the prepared update is valid. So Update and Try Again first look: if `status` is `download-incomplete` and
anything in `/var/lib/dnf/offline/packages` changed in the last 60 s, don't start a second download. Show the downloading state without a percent (pill "Downloading",
accessible name "Downloading Fedora updates", the same card without the squiggle, Settings subtitle empty) and watch that folder with a file monitor.
`download-complete` from get_status ends it as `ready`; 60 s without a change starts our own download. When our own download
fails, read the status before showing a failure: `download-complete` means `ready`. With `download-incomplete`, our own files are recent too, so only a
write in the next 10 s means someone else is still downloading (wait as above); otherwise show the failure. Never start a second download by itself after
a failure. The wait goes on behind the lock screen and ends when the switch or Andromeda is turned off.

The ready count is the number of `Upgrade`, `Install` and `Downgrade` entries in `transaction.json` beside the state file.

## Talking to dnf5daemon

System bus, name `org.rpm.dnf.v0`, manager `/org/rpm/dnf/v0`, all calls asynchronous. Each task opens its own session
(`SessionManager.open_session({})`) and always closes it (`close_session`), also after an error. Nothing is polled.

- **Status:** `Offline.get_status` → `(b pending, a{sv})`. It's the only source for `ready`: the state file can say `download-complete`
  after another package change made it invalid, and get_status then returns an empty map.
- **Check:** status, then `rpm.Rpm.list` with `scope: 'upgrades'`, `latest-limit: 1`, `package_attrs: ['nevra', 'download_size']`
  for the count and total size, then `Advisory.list` with `advisory_attrs: ['advisoryid', 'type']`, `availability: 'updates'`;
  security fixes are the advisories whose `type` is `security`. If the advisory call fails, show the count alone.
  Then, in the same session, `rpm.Rpm.upgrade([], {})` and `Goal.resolve({})`: if the result isn't 2 and every item is `Skipped`, the
  check reports 0 updates (Rev 2, user 2026-12-18: the pill offered 15 updates that a third-party repo held back, and clicking Update
  made it vanish at once). A resolve failure or error keeps the listed count, so Update leads to the visible failure path.
- **Prepare (Update, Update Anyway, Try Again):** one session: `rpm.Rpm.upgrade([], {})`, `Goal.resolve({})`; result 2 is a failure. Then
  `Goal.do_transaction({offline: true, downloadonly: true, interactive: true})` with no timeout. Progress from
  `org.rpm.dnf.v0.Base` signals whose first argument is our session path: total = sum of `download_add_new` sizes; done = the size of every
  item that had `download_end` with status 0 or 1, plus the last `download_progress` of the others. Percent is floored, never goes back and
  stops at 99. `ready` comes only from a get_status after the reply. "Not authorized" (the user closed the password prompt a non-admin gets)
  goes back to `available` without a failure.
- **Restart:** get_status; `schedule_for_next_boot({interactive: true})`; if it fails, don't restart, read the status again and show
  what is true now (normally `available`; the downloads are kept). Then `org.gnome.SessionManager.Reboot` with no timeout. If that returns
  an error and `pending` was false before we scheduled, `Offline.cancel_with_options({interactive: true})`. Because the update is already
  scheduled, the stock dialog opens as "Restart and install updates?" without its check box. Ignore a second click while this runs.

A download keeps going through a screen lock: keep the client and its state outside the feature instance, as spec 95 does with `sessions`.

## When it checks *(F)*

Status 10 s after sign-in, only if the state file exists. First check 3 minutes after sign-in, then 6 hours after the last one (Fedora's update metadata is
cached for 6 hours). A due check is skipped without a network, on a metered connection, while locked and in power saver; it runs when
that ends. Also get_status when a Fedora card opens. A file monitor on `/usr/lib/sysimage/libdnf5/offline/` (debounce 2 s) triggers a
get_status, so an update GNOME Software prepares shows up at once. If the folder doesn't exist, watch its parent and react only to the name
`offline`; never monitor a missing path, which makes GLib poll. Failed checks are silent and keep the last result.

Updates installed another way (a terminal, GNOME Software) clear the pill: a monitor on `/usr/lib/sysimage/libdnf5/packages.toml`, which dnf rewrites
after each transaction, starts a check 10 s after the last change, under the same conditions. If `resolve` has no items, or only `Skipped` ones (held back by a
conflict), nothing is downloaded and the pill goes away until the next check: listing again would only offer the same packages. Since Rev 2 the
check resolves first, so this only happens when something changed between the check and the click.

## GNOME Software's own banner *(F)*

While the Fedora pill is visible as available, downloading or ready, GNOME Software's `updates-available` notification shows no banner: on
`notification-added` of its message tray source, set `notification.acknowledged = true` when `notification.id` is `updates-available`. The
notification stays in the list. Its other notifications and its settings aren't touched. With the pill hidden, everything is stock.
GNOME Software uses the same id and title for critical firmware, so a silenced notification no longer counts as "already announced" for
Andromeda's own firmware notice.

## Settings > About > Updates

Under the Andromeda rows, if the Fedora pill can exist on this PC (no row and no switch otherwise):

| State | Title | Subtitle | Actions |
|---|---|---|---|
| checking | Fedora Linux updates | "Checking for updates" | spinner |
| idle | Fedora Linux is up to date | "Checked 5 minutes ago" | Check Now |
| available | Fedora Linux update available | "295 updates · 26 security fixes · checked 5 minutes ago" | Details, **Update** |
| downloading | Downloading Fedora Linux updates | "34%" | none |
| ready | Fedora Linux is ready to update | "Your computer restarts to install the updates." | **Restart** |
| failed | Fedora Linux update failed | the card's body | Details, **Try Again** |
| the last check failed | Fedora Linux updates | "Could not check for updates." | Check Now |

Then a switch **"Show Fedora updates in the top bar"**, subtitle "Andromeda updates always show there", key `os-updates-enabled`, default on.
With it off the Fedora row is gone and only the switch stays. The rows show for every install type, also where spec 95 shows "Updates come from
your git checkout". Settings gets its state from the Shell (exported like `RunningBuild`: `GetState`, `Activate`, a `Changed` signal), so
there is one client and one download. `Activate` takes only check, start, restart and details, and runs the same code as the pill. Later and x
don't affect this row.

## Code shape

- `features/updatePill.js`: the chip and card from `features/updater.js` (arrival, leave, width, position, keyboard, outside click, fullscreen,
  unredirect), shared by both features. `features/updater.js` keeps the worker, its timers and its view.
- `features/osUpdates.js`: the feature. `lib/osUpdates.js`: pure state, view, counts, percent and timing. `lib/dnf5.js`: the client; the bus is a
  parameter. Feature id `os-updates`.
- New keys: `os-updates-enabled` (b, true), `os-updates-later` (x, 0), `os-updates-dismissed` (s, '').

## Tests

- Unit: every row of both tables, counts and plurals, which state wins, percent, snooze, next check, OS names, combined restart both ways.
- `tools/fake-dnf5.py`: a fake `org.rpm.dnf.v0` (and fake `org.gnome.SessionManager.Reboot`) on a private bus, with scenarios. Probe shells keep
  `os-updates-enabled=false` so nothing reaches the real daemon; the step builds its own feature on the private bus.
- Probe step `osUpdates`: each state's pill and card, both pills together, one card at a time, the combined restart and its Later, restart cancel
  un-schedules, schedule failure doesn't restart, the GNOME Software banner, fullscreen, disable during a download. Both pills with Large Text at
  1.6666667, compact bar included. `updateChip` expects "Update Andromeda".

## Known limits

- A Fedora download can't be canceled (dnf5daemon bug, above).
- Updates from Flatpak, firmware and version upgrades (45 to 46) aren't covered. Atomic systems have no Fedora pill.
- If `packages.toml` doesn't exist yet at sign-in (the Fedora installer creates it), updates installed another way are noticed at the next check.
- Waiting for someone else's download ends when Andromeda is disabled while unlocked, also when GNOME Shell briefly re-enables it after another
  extension is turned off: the pill shows Update again. Turning Andromeda off from the lock screen (only possible from a terminal) doesn't end the wait.
- Turning the switch off while the wait is reading the status can leave its folder monitors for up to 60 s (the dnf5 call has no cancel).
- With an installed Andromeda update waiting and a newer one already offered, the Fedora card has the Fedora-only text, though one restart finishes both.
- If the user cancels the restart dialog and dnf5daemon then refuses to un-schedule, the next restart still installs the update.
- If GNOME Software prepares again after a failed install, the failure pill gives way to "Restart to update".
- The stock Power menu's Restart also installs a prepared update (its "Install pending updates" box), as before.
