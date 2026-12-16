# 64: Restore apps on sign-in, and saved desks

User request (2026-11-15): "are you able to copy ChromeOS's restore on login feature? I'd like something
like this implemented", then "we can possibly copy desk templates too from ChromeOS", then "We need to
have an edge case where a user uses the maximum number of desks". Mockups approved 2026-11-15 ("this is
good"): canvas page **Restore & saved desks**, boards `RestoreAsk`, `RestoreSettings`,
`SaveDeskOverview`, `SavedDesksLibrary`, `SavedDesksAtLimit`. Read each board's `.dc.html` for exact
px values; text in this spec wins over the boards where they differ.

User choices: restore defaults to **Ask every time** (Always restore and Don't restore are the other
choices); build all three desk parts (Save as template, Save for later, the Saved desks library).

Two parts, one commit each: **Part A** (snapshot, relaunch engine, restore on sign-in, prefs row) and
**Part B** (saved desks in the overview). Part B reuses Part A's engine. Part A must not edit
`features/desks.js` or `features/desksOverview.js`; Part B waits until spec 12 Rev 35 and spec 63 are
on master (another session owns them), then edits both.

**Part B canceled (2026-11-15):** after trying it in a nested shell the user said "Scrap Saved
effort". It was built and reviewed on branch `saved-desks` (070b1c74) and never merged; the branch is
deleted. Only Part A ships. The Part B sections below are kept for reference only.

## What this can and can't restore

Andromeda records which apps are open and where their windows are, then relaunches the apps and moves
their windows back. It doesn't restore what's inside a window: apps bring back their own documents and
tabs if they do that themselves (Chrome with "Continue where you left off", Text Editor, Files). A
terminal comes back empty.

Mutter 51 implements `xdg_session_manager_v1` and GTK 4.24 has restore reasons, but mutter only turns
the protocol on behind the `SessionManagementProtocol` debug flag, so nothing here may depend on it.

## Shared: the window record

A **window record** is a JSON object:

```
{ app: "org.gnome.TextEditor.desktop",   // Shell.App id
  title: "notes.md - Text Editor",        // for matching only, never shown
  desk: 2,                                // workspace index, 0-based
  monitor: {index: 0, x, y, width, height},   // the monitor's layout rect when saved
  frame: {x, y, width, height},           // get_frame_rect(), stage coordinates
  state: "normal" | "maximized" | "fullscreen" | "left" | "right" |
         "top-left" | "top-right" | "bottom-left" | "bottom-right",
  minimized: false,
  stack: 5 }                              // position in global.display.sort_windows_by_stacking
```

Recorded windows: `Meta.WindowType.NORMAL`, not override-redirect, not skip-taskbar, no transient
parent (dialogs reopen with their app), on one desk (not on all workspaces), with a Shell.App from
`Shell.WindowTracker` whose id doesn't start with `window:` (no .desktop file means we can't relaunch
it), and allowed by `sessionExitWindowAllowed()` from `lib/sessionExit.js` (this excludes
Andromeda's own clients). Flatpak and Snap apps are fine: their Shell.App ids are normal desktop ids.

`state`: `fullscreen` if `is_fullscreen()`; `maximized` if both maximize flags are set; a half or
quarter from `features/windowTiling.js` (see below); else `normal`. `frame` is always the floating
rect when known (windowTiling's remembered floating rect for tiled/maximized windows, else the frame),
so a window that can't be re-tiled still opens at a sensible size.

**Tiling.** Add two public methods to `WindowTilingFeature`: `getTile(window)` returns `'left'`,
`'right'`, a quarter, or `null` (quarters through the existing `getQuarter`; halves when the frame
matches `tileRect(area, 'left'|'right')` within 1 px, or stock's vertical-maximize half tile), and
`tile(window, side, monitor)` applies it through the same path a drop uses (`tileQuarter` for
quarters, `_applyTile` for halves). Both return null/false when the feature is off; the engine then
falls back to `frame`.

## Shared: the relaunch engine (`lib/deskLauncher.js`)

`launchRecords(records, {targetDesk = null, mode: 'restore' | 'template'})` returns a handle with
`cancel()` and a `done` promise resolving to `{placed, missing, overflow}`.

1. Group records by app. Skip apps that `Shell.AppSystem.lookup_app()` can't find (uninstalled): they
   count as `missing`.
2. Launch each app once, in record stack order (bottom first, so the top window opens last):
   - not running: `app.launch(0, desk, Shell.AppLaunchGpu.APP_PREF)` with the first record's desk;
   - running (template mode only; restore never runs with the app already open on purpose, see Part
     A): `app.open_new_window(desk)` per record if `app.can_open_new_window()`, else skip the record.
3. **Matching.** Listen to `global.display` `window-created`. A new window is a candidate when its
   Shell.App (look it up again on the window's first `notify::wm-class` / `shown` if the tracker
   didn't know it yet) is a pending app and it passes the record filter above. Assign it to that app's
   unplaced record with the closest title (exact match, then longest common prefix), else the first
   unplaced record in stack order. A window that arrives after all of its app's records are placed is
   left alone.
4. **Extra windows** (restore mode): when an app was launched and, 4 s after its last new window, it
   has fewer windows than records, call `open_new_window` for the rest only if `can_open_new_window()`
   and the app isn't a browser (`_isBrowser`-style check from `lib/sessionExit.js`; export it).
   Browsers restore their own windows or the user doesn't want blank ones. Template mode always opens
   one window per record.
5. **Placing.** Wait for the window's actor `first-frame` (or `shown` if the actor is already painted),
   then in a `Meta.LaterType.BEFORE_REDRAW` later:
   - move to the record's desk (or `targetDesk` in template mode) with `change_workspace_by_index`;
   - pick the monitor: the current monitor whose layout rect equals the recorded one, else the
     recorded index if it still exists, else the primary. When the monitor differs in size, scale
     `frame` from the old monitor rect to the new work area and clamp it inside;
   - `normal`: `move_resize_frame(true, ...)`; `maximized`: set the floating frame first, then
     `maximize()`; `fullscreen`: frame, then `make_fullscreen()`; halves/quarters: frame, then
     `windowTiling.tile()`; `minimized`: `minimize()` last;
   - for a same-size maximized restore, step both dimensions by one pixel so Mutter gets a configure
     with a position, shrinking if either dimension is above its minimum and growing otherwise.
     Then maximize in the same turn and give window tiling the intended floating frame. If the frame
     is outside the 8 px tolerance for fullscreen restore, wait until a size or position change
     brings it within tolerance or 5 s elapses.
     Known limit: a maximized record smaller than the app's minimum size returns at the app's default
     position. Mutter doesn't let a window get that small, so only a raised minimum could cause it.
   - when a launch ends without cancellation in an unlocked user session, use each placed window's
     current desk. Skip closed windows, hidden windows, windows saved as minimized, and windows
     that aren't showing on their own desk, including when Show Desktop is active. On inactive
     desks, raise the remaining windows and mark them most recently used in saved stack order,
     bottom first, without changing focus. On the active desk, activate only the top eligible window
     in saved stack order.
   Windows already mapped by another path (another extension, the app's own restore) are still moved;
   if the app put a window back itself and its frame is within 8 px of the record, leave it.
6. **Ending.** The handle resolves when every record is placed or missing, or 30 s after the last
   launch, whichever is first. Unplaced records count as missing. `cancel()` stops matching and
   launching right away; windows already open stay where they are.
7. Disconnect everything on resolve, cancel, and feature disable.

Never poll (the user's battery rule): everything is driven by `window-created`, `first-frame` and timeouts.

### Desk count and the 16-desk limit

`features/desks.js` caps desks at `MAX_DESKS = 16` (spec 12 Rev 20). The engine never calls
`append_new_workspace` directly.

- **Restore (Part A):** uses only the existing public API, `addDesk()` and `canAddDesk`, so Part A
  doesn't edit `features/desks.js` (spec 63 is changing it at the same time). A record's desk that
  doesn't exist is added with `addDesk()`, in order, until it returns null. Records whose desk still
  doesn't exist go to the last desk and count as `overflow`; the notification names that desk's
  number (16 at the limit).
- **Template / saved for later (Part B, after spec 63 merges):** add `reserveDesk()` to `desks.js`:
  `addDesk()` plus a synchronous guard, returning the new workspace or null at the limit. It must not
  change `combineDesk`/`_removeWorkspace` or the `workspace-names` handling that spec 63 owns. The
  desk is reserved *before* any app launches, so `canAddDesk` turns false at once and a second click
  at 15 desks can't make desk 17. All records go to that desk; their `desk` field is ignored.
- If desks is turned off (`desks-enabled` false), restore still runs with GNOME's own workspaces:
  records past the last workspace go to the last one. Saved desks UI doesn't exist then.

## Part A: restore on sign-in

### Snapshot

New module `features/sessionRestore.js` (`SessionRestoreFeature`), registered for mode `['user']`
only. It writes `GLib.get_user_state_dir()/andromeda/session.json`:

```
{ version: 1, savedAt: <unix ms>, clean: false, desks: <n_workspaces>, windows: [records...] }
```

- **When:** debounced 2 s after `window-created`, a window's `unmanaged`, `workspace-changed`,
  `position-changed`, `size-changed`, `notify::minimized`, `notify::fullscreen`,
  `notify::maximized-horizontally`/`-vertically`, and `workspace_manager` `workspaces-reordered` /
  `notify::n-workspaces`. Connect per window with `connectObject(..., this)`; drop on unmanaged.
  Write only when the JSON text differs from the last write. Write with
  `Gio.File.replace_contents_bytes_async` (atomic rename; never synchronous I/O on the main thread).
- **Session end:** `lib/sessionExit.js` emits `session-exit` (true) when the logout/shutdown animation
  starts, before `_closeWindows()` closes anything. On it: cancel the debounce, write the current
  snapshot with `clean: true` immediately, and **freeze** (stop updating until a `session-exit` false,
  which means the exit was canceled and recording resumes, writing `clean: false`). Without the freeze,
  the windows closing at logout would empty the snapshot.
- **Clean flag:** the first write of each session sets `clean: false`. If the Shell crashes or the
  machine loses power, the last debounced snapshot stays with `clean: false`.
- Keep the watchers in the user and unlock-dialog modes. Skip routine recording while locked and
  flush pending changes when locking or when GNOME temporarily disables the recorder.
- An empty snapshot (no recorded windows) is written as well: closing everything and signing out
  means nothing to restore.

### At sign-in

On `enable()` in the user session, read `session.json` once (async) **before** the first snapshot
write, keep it in memory as the pending restore, then start recording. Only act on it once per
login: store the snapshot's `savedAt` in a new key `session-restore-handled` (int64) and skip a
snapshot whose `savedAt` equals it. Re-enabling the extension mid-session (or the lock screen) must
not offer a restore.

Do nothing if the pending snapshot has no windows, is older than 30 days, or `version` isn't 1.

Setting `session-restore-mode` (string enum `ask` | `always` | `never`, default `ask`):

- **never:** discard.
- **always** and `clean: true`: wait until the session is settled (`Main.layoutManager` `startup-complete`
  has fired and 3 s have passed, so autostarted apps and the login animation are done), then restore
  silently.
- **ask**, or **always** with `clean: false`: after the same settle wait, show the notification below.
- An app in the snapshot that's already running when the restore starts (autostart, the user opened it)
  is skipped: its windows are left where they are.

### The notification (board `RestoreAsk`)

A `MessageTray.Notification` from a source titled **Andromeda** with the restore icon (draw
`icons/restore-symbolic.svg`: circular arrow with clock hands, 16 px grid, like the board's glyph).
Urgency HIGH (shows as a banner), `resident: true` so it stays in the tray until handled.

- Title **Restore apps?**
- Body: clean → `Reopen the N apps you had open when you signed out?`; not clean → `The last session
  didn't end normally. Reopen your apps?` N counts apps, not windows (1 app → "the app").
- Up to five app icons (24 px circles as on the board, the apps' real icons) and a `+N` chip for the
  rest. If the notification card can't hold custom content in GNOME 51, put the app names in the body
  instead (`Files, Chrome, Text Editor and 4 more`) and say so in the commit message.
- Actions **Settings** (opens Andromeda's preferences on the Appearance page, scrolled to the row) and
  **Restore** (primary style).
- Dismissing it, or it leaving the tray without a choice, discards the snapshot (it's already marked
  handled).

While restoring, replace the notification's body with `Restoring apps…` and its actions with **Stop**
(`cancel()`); destroy it when the handle resolves. When the handle reports `overflow > 0` or
`missing > 0`, show one more notification (board `SavedDesksAtLimit`, right column):

- Title **Apps restored**; body `N windows from desks past 16 are on Desktop 16.` and/or
  `N apps couldn't be opened.` (uninstalled or never showed a window); overflow adds an action
  **Show Desktop 16** that activates that desk. A normal restore ends silently.

### Preferences (board `RestoreSettings`)

The **Desks** group on the Appearance page in `prefsPages.js` gets an `Adw.ComboRow` titled
**Restore apps on sign-in**, subtitle `Reopens apps on the same desks and puts their windows back`,
options **Ask every time**, **Always restore**, **Don't restore**, bound to `session-restore-mode`.
This is a new key with a row, which the "Simpler preferences" rule allows (it's a new choice, not a
removed row). The board's "Saved desks" row is not built.

## Part B: saved desks (canceled, not built on master)

### Storage

`GLib.get_user_data_dir()/andromeda/saved-desks.json`, written like the snapshot:

```
{ version: 1, desks: [ { id: <uuid>, kind: "template" | "later", name, savedAt, windows: [records] } ] }
```

At most **6** of each kind. Records keep their monitor and frame; `desk` is dropped. A saved desk with
no recorded windows isn't saved (the buttons are insensitive on an empty desk, tooltip
`This desk has no apps to save`).

### Overview buttons (board `SaveDeskOverview`)

Only while `desks-enabled` is on, in the overview's window picker (not in search or the app grid), on
the primary monitor:

- **Save as template** and **Save for later**: two 40 px pills centered under the **active** card,
  16 px below its bottom edge, 12 apart; padding 0 18 0 14, 18 px icons (draw
  `icons/desk-template-symbolic.svg` and `icons/desk-later-symbolic.svg` from the board's glyphs),
  14 px semibold, background surfaceBright (the desk chip's color), onSurface text; hover = the
  overview's 3 px primary ring (spec 12 Rev 3 hover values). Tooltips (the New desk tooltip's look):
  `Keeps this desk open; launch the template any time` and `Closes this desk and its windows; reopen it
  from Saved desks`. If the gap under the card is under 72 px, lower the card scale in
  `_computeCardGeometry` until it fits, but never below the existing 0.6 floor; below that, put the
  pills inside the card's bottom edge, 12 px up.
- They fade out with the cards while a desk scroll runs (like New desk) and when the overview closes.
- **Saved desks** button at the right end of the thumbnail strip's band, 24 px from the monitor's
  right edge, vertically centered on the thumbnails: 40 px pill, a four-square icon, label
  `Saved desks` and a count badge (20 px circle, primary/onPrimary, 12 px) when there's at least one.
  Hidden when nothing is saved, so the strip looks as it does today for people who never save. It
  must not overlap the strip: when the strip is wide (scroll arrows visible), the strip's available
  width shrinks by the button's width + 24 px.

**Save as template:** record the active desk's windows (Shared filter), add a template named after the
desk (`getName(index)`), open the library with the new card's name selected for editing. At 6
templates the button is insensitive with tooltip `You can save up to 6 templates. Delete one first.`
Nothing old is ever dropped.

**Save for later:** record, add a `later` entry named after the desk, then `removeDesk(index)` (it
closes the windows and removes the desk with the existing exit motion). If `removeDesk` resolves false
(an app kept a window open, for example an unsaved-changes dialog), keep the entry and the desk, and
`Main.notify('Some windows are still open', 'The desk was saved. Close the remaining windows to finish.')`.
With one desk, Save for later closes its windows and leaves that desk empty (renamed to the default).
Same 6-entry cap and tooltip wording with "desks saved for later".

### The library (board `SavedDesksLibrary`)

Opening Saved desks replaces the active card's contents with the library sheet: the same box,
radius 28, the card fill; neighbor cards and the Save pills hide (fade 150 ms); a **Back to desks**
pill takes the Save pills' place. Escape, Back, clicking a thumbnail (which also switches desk) or
closing the overview leaves the library. The thumbnails strip stays and keeps working.

Inside, padding 24 32, two sections (14 px bold headers **Templates**, **Saved for later**, 12 px
below; sections 26 apart; a section with no cards isn't shown):

- **Template card:** 300 wide, radius 20, surfaceBright, padding 12. Name row 28 px: name 15 px bold,
  window count 12 px right (`4 windows`). A 150 px layout preview: radius 12, the wallpaper's blurred
  copy is not needed, use the overview backdrop color, with each record's frame drawn as a rounded
  rect scaled from its monitor (light fill for the top window, dimmer for the rest, max 6 rects). App
  icons row below, 24 px, up to 6 then `+N`.
- **Saved-for-later card:** 300 wide, name 15 px bold, `Saved <date> · N windows` 12 px (date as
  "just now", "Nov 12", or "Nov 12, 2025" in other years), app icons row.
- **Hover / focus:** 3 px primary ring; a **Use template** (templates) pill centered on the preview,
  40 px, primary/onPrimary; a delete button at the card's top-right inside the preview, 32 px circle,
  trash icon, `aria`/accessible name `Delete template <name>`. Saved-for-later cards open on a click
  anywhere on the card (accessible name `Open <name>`) and also get a delete button.
- **Rename:** clicking the name turns it into an inline entry (spec 12's rename rules: editable only
  once focused, Enter/focus-out commits, Escape reverts, empty → the old name, max 300 chars, typing
  doesn't start overview search). A just-saved card opens in this state with the text selected.
- **Use template:** `reserveDesk()`, then the engine in template mode targeting it, then leave the
  library and switch to the new desk (the existing add-desk scroll). Template stays.
- **Open (saved for later):** same, then remove the entry. If the engine reports missing apps, keep
  nothing extra; show `N apps couldn't be opened.` with `Main.notify`.
- **Delete:** removes the card at once with a 150 ms fade and a snackbar-style undo is **not** needed;
  the card just goes.

Keyboard: Tab moves through cards and their buttons in reading order; Enter/Space activates; Delete on
a focused card deletes it.

### At the desk limit (board `SavedDesksAtLimit`)

When `canAddDesk` is false (16 desks):

- **Use template** and **Open** are shown at 38% opacity (`DISABLED_OPACITY` in desksOverview.js,
  New desk's value) and do nothing on click, Enter or Space; keyboard focus still reaches them. Their
  tooltip: `You have 16 desks, the most allowed`.
- A banner at the top of the library: 48 px, radius 24, surfaceBright, an info icon, and
  `**16 of 16 desks open.** Close or combine a desk to open a saved one.` It appears and disappears
  live as the count changes (`onCountChanged`).
- Saving still works: Save as template and Save for later stay enabled (Save for later frees a desk).
- The reservation rule above makes the 15 → 16 case safe: the buttons dim the moment the desk is
  reserved, before its apps open.

## Settings and metadata

- New keys: `session-restore-mode` (s, default `'ask'`, choices ask/always/never) and
  `session-restore-handled` (x, default 0). No feature toggle key: restore is governed by the mode;
  saved desks by `desks-enabled`. Register `session-restore` in `extension.js` for `['user']`, always
  on.
- `glib-compile-schemas --strict --dry-run schemas/` must pass.

## Testing

Unit (`tools/session-restore-test.js`, GJS with doubles): record filter, state detection, title
matching, monitor rescaling and clamping, the 16-desk overflow mapping, reservation at 15 → 16, the
6-entry caps, snapshot freeze on `session-exit` and resume on cancel, the handled-once rule, the
clean flag.

Probe (`tools/probe/runprobe.sh`, a `sessionRestore` step and a `savedDesks` step; Claude runs it):

- With two test windows on desks 1 and 3 (one maximized, one at a set frame), the snapshot file has
  both records within 3 s; moving one rewrites it; closing one rewrites it; locking doesn't.
- `session-exit` true writes `clean: true` and later window closes don't change the file; false resumes.
- Feed a snapshot of the probe's test client and call the restore path directly (bypassing the
  settle wait): the window opens on the recorded desk with the recorded frame (±2 px) and state.
- Overflow: a record on desk 20 lands on desk 16 and the handle reports `overflow: 1`.
- Save as template on a desk with one test window: one entry; Use template creates a new desk with the
  window placed; at 16 desks Use template is at 38%, inert, and the banner is visible; deleting a desk
  hides the banner.
- Save for later removes the desk and its window; Open brings both back and drops the entry.
- `PROBE_MODE=shots`: `saved-desks-overview.png`, `saved-desks-library.png`,
  `saved-desks-limit.png`; compare with the boards.
- disable() with a launch in progress and with the library open: no leftover actors, signals or
  sources; the strip is stock-restyled as before.

Then the user logs out with apps open and logs back in to try it. Not on the login or lock screen.

## Revision 2026-12-13: windows on a desk that isn't showing
An app that reports its start (`StartupNotify=true`) opens its window straight on its saved desk. Mutter doesn't show a window on a hidden
desk, so none of the signals the restore waited for arrived: it ran into its 30 s deadline, said "1 app couldn't be opened", and the window
had its default size in the center of the desk.
- `notify::mapped` on a window off the active desk now counts as ready. The saved position, size and state are applied there at once, the
  window counts as placed, and the restore doesn't switch desks, raise or focus anything.
- A client may only commit the new size once its desk shows. The position is set before that, so the window never starts in the center.
- Fullscreen needs the committed floating frame first. If that isn't there yet it follows when the client commits it, at most 5 s after the
  first visit, and is dropped on Stop, close, a move or resize by the user, a desk or monitor change, and `disable()`.
- An app that opens no window is still reported after the same deadline.
- Tests: `tools/session-restore-test.js` and the probe step `launchUnpinned` (normal, maximized, half, quarter, fullscreen, minimized and a
  monitor that is gone, each on the other desk).

## Power off while locked (user request 2026-12-14)
Locking and then powering off left the snapshot `clean: false`, so the next sign-in said "The last session didn't end
normally" and "Always" didn't reopen anything. Recording stays off while locked, but:
- On `session-exit` (true) while `Main.sessionMode.isLocked`, the newest snapshot from before the lock is written again
  with `clean: true`, and recording freezes as usual. With no snapshot yet, nothing is written.
- On `session-exit` (false) while locked, the same snapshot goes back to `clean: false`. Recording resumes at the unlock.
- A change still waiting for its 2 s debounce when the session locks is written at once instead of being dropped.
  `extension.js` calls `flush()` before it turns off the user-only features, so window tiling can still describe tiles.
- Runtime teardown also flushes before disabling any features. A rebase after unlock keeps the tiled state, floating
  frame and split ratio, even if window tiling was enabled after the recorder.
- The current login's latest snapshot and serialized writes carry across a rebase, so a lock-screen shutdown marks
  the flushed snapshot clean. If the exit was canceled while the recorder was off, the replacement clears the clean
  mark in the shared writer as soon as it enables, even while locked.
- If shutdown begins before the re-enabled recorder's asynchronous read completes, the clean mark waits for
  the read and then uses the latest snapshot from this login. Canceling during the read clears the pending mark.
- The clean flag has one input, the exit state in `lib/sessionExit.js` (spec 14 "Exit lifecycle"): `session-exit` (true)
  sets it, `session-exit` (false) clears it and is emitted only when the exit was canceled or refused, and a recorder
  that enables reads `sessionExit.ending`. A rebase after the hand-off leaves that state alone, so the snapshot stays
  clean and Always reopens the apps at the next sign-in. A recorder that joins an exit already in progress never takes
  a new snapshot (the exit has closed windows by then); it marks this login's latest snapshot clean.
- `tools/session-restore-test.js` checks a missed cancellation while locked, tile metadata during reverse teardown,
  shutdown during the re-enabled recorder's first read, recording after unlock and a rebase after the hand-off.
