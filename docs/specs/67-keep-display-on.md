# 67: Keep display on

A Quick Settings tile that keeps the screen from dimming, blanking, locking or sleeping while idle.
Replaces the user's Caffeine extension (`caffeine@patapon.info`). The name is ChromeOS's
(Settings > Power > When idle > Keep display on).

## Tile

- `QuickMenuToggle` registered through a `QuickSettings.SystemIndicator` added with
  `Main.panel.statusArea.quickSettings.addExternalIndicator()`, only in the `user` mode (like
  Focus's tile). Class name `KeepDisplayOnToggle`; `lib/qsTiles.js` id `keep-display-on`;
  `features/qsEdit.js` label "Keep awake", in the Display category after Night Light.
- Title "Keep awake" (user choice 2026-11-15: "Keep display on" ellipsized on a wide tile at 1.667; the details page keeps "Keep display on" as its heading, and the QS edit catalog says "Keep awake"). Subtitle: none while off; "On" until turned off; "Until 3:45 PM" with a
  timer (`clock-format`, as spec 66).
- Icon: `icons/andromeda-keep-display-on-symbolic.svg`, our own drawing (Rev 2, user choice 2026-11-28, picked
  from twelve candidates; it replaces the 2026-11-15 solid mug, which replaced the Zs): an outlined cup with a ring
  handle on a saucer and two wisps of steam. Drawn on a 24 px grid with 2 px round strokes, then outlined as
  filled paths only (St's symbolic recolor forces a fill on every shape); cup, handle, saucer and each wisp are
  separate paths so the tile's on/off icon motion (spec 01) can move them on their own. Never copy Caffeine's
  files or Material icons.
- Clicking the tile toggles it; turning on uses the last chosen duration.
- Its menu (Andromeda turns it into a details page, dual-target like Internet): header "Keep
  display on", subtitle "Your screen won't dim, lock or sleep while this is on", 16 px above the first row. Radio rows:
  "Until you turn it off", "For 30 minutes", "For 1 hour", "For 2 hours", 56 dp tall (single-line list item; other details rows are 72). Choosing one turns it on
  for that time (restarting the timer) and stores the choice.
- A top-bar status icon (same icon) shows while it is on, in the QS indicators box.

## Behavior

- On: `org.gnome.SessionManager.Inhibit('andromeda@kent', 0, 'Keep display on', 8)` (8 = idle:
  blocks dim, blank, auto-lock and idle suspend), async. Off: `Uninhibit(cookie)`. Never `call_sync`.
  Closing the lid still suspends (logind), as on ChromeOS.
- While the screen is locked, release the inhibitor so the lock screen blanks normally; take it
  again on unlock if still on. Register the feature for `['user', 'unlock-dialog']` for this.
- Timer: store the wall-clock end time; one GLib source to it. On resume (`prepare-for-sleep`
  false) re-arm from the wall clock (monotonic sources stop during suspend) and turn off if past.
- Not persisted across sign-in: every session starts off. `disable()` uninhibits, removes the
  source, indicator and tile.
- Key `keep-display-on-duration` (i, minutes, default 0 = until turned off; 30, 60, 120), no prefs
  row: the menu is the UI. `_featureKey('keep-display-on')` returns null (always on, removable
  from Quick Settings through edit).

## Probe

Tile present in QS, toggling adds and removes the inhibitor (check with
`org.gnome.SessionManager.IsInhibited(8)` on the probe bus), a 30-minute choice shows "Until …",
lock releases the inhibitor and unlock retakes it, disable leaves no inhibitor.
