# 08 Clipboard and Tote restyle

Boards: "clipboard (Googlebook style)", "tote (Googlebook style)".
Files: `features/clipboard.js`, `features/tote.js`, `stylesheet.css`. Behavior unchanged;
look only.

Both popups use the README popup shadow, drawn by `lib/softShadow.js` because St truncates `box-shadow` at the blur radius.
Both popups: panel (376, radius 36, padding 14 16 16, shadow). Header row 36: spacer 36 ·
centered title 17 600 · 36 circle action button at the end.

## Clipboard
- Header action: settings gear (opens the extension's clipboard settings).
- Subtitle 12 centered: "Select an item to paste it · Super+C", 16 below.
- Items: grouped cards (min 72, outer 28 / inner 4, gap 2), padding 12 8 12 20.
  Newest item: accent fill, onPrimary text, plus a "Ctrl+V" chip (11 600, padding 2 8,
  radius 9, white 22%). Text items: up to 2 lines. Images: preview flex, 96 tall, radius 16.
  Each item: × button 36 circle at the end.
- Footer: full-width "Clear all" pill 40 tall, radius 20, tile color, 12 above.
- Panel and Super+C popups keep the header/footer fixed and scroll overflowing items with an overlay scrollbar within the opening monitor's work area; keyboard focus stays visible.

## Tote
- Files integration installs Pin to Tote and Unpin from Tote together; user-session enable refreshes recognized stale copies while preserving unrelated scripts.
- Header action: folder button → opens Files.
- Sections with 14 bold titles (padding 4/10 18 2): **Pinned files**, **Screen captures**,
  **Downloads**.
- File rows: grouped (56 tall, outer 20 / inner 0, gap 2), 24 file icon, name 14 500,
  pin button 44: pinned = accent square radius 12 with filled pin; unpinned = lighter circle
  radius 22 with outline pin.
- Screen captures: 3 thumbnails per row, 72 tall, gap 4, rounded as one group (outer 20,
  inner 4); recordings get a 32 dark circle play badge.
- Keep the existing empty-state prompt text.
- *Rev (2026-12-16, user request)* The Stash button stays in the top bar when there are no items. It then shows the
  plain Stash icon, the same one as with "Hide previews", and opens to the prompt text. Clearing or removing the last
  item leaves an open Stash open.
  Known limit: if another program deletes the only pinned file while its item menu is open, its row and preview stay
  until that menu closes, as with any other item.

## Rev 2 (2026-11-02): pinned clipboard items
The user wants clipboard items they pin to survive signing out (and reboots).
- Each clipboard item gets a pin button before its × button, styled like Tote's pin button
  (44: pinned = accent square radius 12 with a filled pin, onPrimary; unpinned = lighter
  circle radius 22 with an outline pin). Accessible names "Pin" / "Unpin". The newest item's
  accent row keeps the button readable (onPrimary outline pin on primary).
- Pinned items show first, under a 14 bold "Pinned" section title (Tote's section style),
  then the history under "Recent" (titles only when both groups are non-empty). Pinned
  items don't count toward the 5-item history limit; up to 25 pins (the pin button is
  insensitive with tooltip-free accessible description "25 pins at most" when full).
- Selecting a pinned item pastes it like any item and keeps it pinned (it may also appear
  in Recent; dedupe by hash: show it only in Pinned). "Clear all" clears Recent only; × on a
  pinned item unpins and removes it.
- Storage: `~/.local/share/andromeda/clipboard/pins.json` (`[{type, text?, mime?, uris?,
  file?, hash, pinnedAt}]`, newest first) with image bytes in
  `~/.local/share/andromeda/clipboard/<hash>.<ext>` (from the mime). Create the folder 0700
  and files 0600. Write atomically and async (`replace_contents_async` with a backup-free
  replace) after each pin change; never write unpinned history. Load once in enable() (async;
  the menu shows pins when loaded). Delete an image file when its pin goes away. A missing or
  corrupt file means no pins (log once, don't throw).
- File items keep their uris; if a pinned file no longer exists, show it dimmed with
  "Missing" and still allow unpin.
- Export a read-only accessor for spec 18 (Quick Insert): `getClipboardEntries()` returning
  `{pinned: [...], recent: [...]}` copies (no actors), and an
  `ignoreNextCopy(text)`/`ignoreNextCopy(mime, bytes)` hook so a temporary paste by
  `lib/insertText.js` doesn't enter the history.
- Probe: pin two items (text + image), disable/enable the feature, both come back from disk
  (in a temporary XDG_DATA_HOME, which the probe already has), unpin removes the image file,
  Clear all keeps pins, file mode is 0600.

## *Rev (2026-11-06)* Clipboard size limit (user request 2026-11-06)
The clipboard popup's history list is at most 420 tall, and past that it scrolls with a visible scrollbar like Quick Insert's. The existing work-area limit still applies when it's smaller.


## *Rev (2026-11-24)* Video thumbnails in Stash (user request 2026-11-24)

Screen recordings in Stash showed the icon theme's generic video icon (MoreWaita's orange
`video-mp4`): Stash only read thumbnails that already existed in the cache, and Nautilus makes
them only when someone browses the folder. Stash now makes the missing thumbnail itself.

- When a recent or pinned item has no valid thumbnail and is not an image Stash decodes itself,
  Stash asks `GnomeDesktop.DesktopThumbnailFactory` (`gi://GnomeDesktop?version=4.0`, size
  `LARGE`, one factory per enable) whether it `can_thumbnail(uri, mime, mtime)` and has no
  `has_valid_failed_thumbnail(uri, mtime)`. If so it calls `generate_thumbnail_async`, then
  `save_thumbnail_async` into the shared XDG cache (so Nautilus reuses it), and shows the pixbuf.
  On failure it calls `create_failed_thumbnail_async`, so a broken file is not retried, and keeps
  the icon. Tested: an mp4 screencast thumbnails in ~90 ms through the factory.
- This applies to any type the system thumbnailers handle (video, PDF, office), not only video,
  and goes through the existing thumbnail queue (`MAX_THUMBNAIL_REQUESTS`), the
  `_cancellable` and the record-identity check. Nothing blocks the main loop: async calls
  only, never `generate_thumbnail` or `lookup`-then-sync loads.
- Video items (`mime` starts with `video/`) keep the existing play badge (32 px
  `chromeos-tote-play`, unchanged) on the 112x72 "Screen captures" tiles. It used to follow the
  `recording` source type; it now follows the mime type, so any video gets it, on the thumbnail
  and on the icon fallback. Not on the 22/24 px tray and row icons.
- Until the thumbnail arrives the theme icon stays, then the tile updates in place through the
  existing refresh path.

## *Rev (2026-11-30)* Nothing to paste: a nudge at the text cursor (user request 2026-11-30)

Pressing Ctrl+V in an app's text field while the system clipboard is empty does nothing today, which looks
like a broken shortcut. ChromeOS shows a hint in this case. Andromeda now shows a small card under the text cursor:
"Nothing to paste". The user picked mockup A from https://claude.ai/artifact/6tFzDof8j3Mx9fLmpFoSaQ.
It belongs to the clipboard feature (`clipboard-enabled`, user mode only): no new key and no prefs row.

### How Ctrl+V is seen (measured 2026-11-30, nested headless shell, zenity entry)
- `Clutter.Event.add_filter(null, ...)` never sees keys typed into a Wayland client; don't use it.
- `global.display.grab_accelerator('<Control>v', Meta.KeyBindingFlags.NONE)`, with
  `Main.wm.allowKeybinding(Meta.external_binding_name_for_action(action), Shell.ActionMode.NORMAL)`, fires
  `accelerator-activated`, and the app does **not** get that Ctrl+V. After `ungrab_accelerator` Ctrl+V pastes
  normally again. So the grab is held **only while the clipboard is empty** (and the other conditions below), never
  all the time.
- Stock `Main.inputMethod` (GNOME 51 `misc/inputMethod.js`) sets `this._currentFocus` in `vfunc_focus_in/out`
  whenever a Wayland text field gains or loses focus, `this._purpose` (an `IBus.InputPurpose`) in
  `vfunc_update_content_purpose`, and, while IBus is connected, `this._cursorRect = {x, y, width, height}` (stage
  coordinates, logical px, follows typing) in `vfunc_set_cursor_location`. GJS binds vfuncs at class
  registration, so patching the prototype does nothing. Instead, while the feature is on, Andromeda defines
  **instance accessor properties** for these three fields on `Main.inputMethod`. Each keeps the stored value in a
  closure and calls back on set. Before installing any, check the own property descriptors of all three fields.
  If any field already has an own accessor or is non-configurable, install nothing, log once, and keep the nudge
  inactive until the next enable. Otherwise install them one at a time. If any install fails, roll back the
  installed accessors, log once, and keep the nudge inactive until the next enable. At disable, stop the setter
  callbacks first. Restore each property independently if it still has Andromeda's descriptor: remove the accessor with
  `delete` and assign the current value back as a plain data property. A restore failure leaves the rest of
  cleanup running. The `_cursorRect` value stays after focus-out (stale), so a rect counts only if it was set
  after the latest focus-in.

### Armed: when the grab is held
Hold the grab exactly while **all** of these are true; otherwise ungrab:
1. The clipboard feature is enabled and `Main.sessionMode.currentMode === 'user'` (not locked).
2. The clipboard is blank: `global.display.get_selection().get_mimetypes(Meta.SelectionType.SELECTION_CLIPBOARD)`
   is empty, **or** every offered type is one of the exact types read by `St.Clipboard.get_text`
   (`text/plain;charset=utf-8`, `UTF8_STRING`, `text/plain`, `STRING`) and its text is the empty string.
   Any other offered type keeps Ctrl+V available to the app. A `null` text result means unknown and never counts
   as blank. Clear all sets the clipboard to `''` because Mutter's clipboard manager (`meta-clipboard-manager.c`)
   restores the last saved text whenever the owner goes away, so an unset owner would bring the old text back.
   On every CLIPBOARD `owner-changed` the clipboard counts as **not**
   blank right away (synchronously, so the grab drops before a real copy can be pasted). For a text-only offer,
   one async `St.Clipboard.get_text` read (serial-guarded, like `_readClipboard`) may mark it blank and re-check.
3. `global.display.focus_window` exists, is not fullscreen, and `global.stage.key_focus` is null or the
   stage itself, so the app (not a shell entry, popup or the overview) has the keyboard.
4. `Main.inputMethod._currentFocus` is non-null (a client text field has focus).
5. Not a terminal or an editor where Ctrl+V means something else: `_purpose !== IBus.InputPurpose.TERMINAL`,
   `!isTerminal(window)` (`lib/insertText.js`), and the window's WM class doesn't match
   `/^(emacs|gvim|neovide)$/iu`.

Re-check **synchronously** (no idle or later; a copy followed by a quick Ctrl+V must paste) on: CLIPBOARD selection
`owner-changed`, the three accessor setters, `global.display` `notify::focus-window`, the focus window's
`notify::fullscreen`, `global.stage` `notify::key-focus`, `Main.sessionMode` `updated`, and the feature being
enabled or disabled. Grab and ungrab only when the result changes. If `grab_accelerator` returns 0 (another binding
owns Ctrl+V), log once and stay unarmed until the next enable.

Andromeda's own pastes (the clipboard popup's paste, `lib/insertText.js`) set the clipboard before they press their
virtual Ctrl+V, so `owner-changed` ungrabs first. Keep it that way, and add the probe check below.

### On Ctrl+V while armed
Run all the checks again. If they fail, ungrab and show nothing. Otherwise show the nudge, or, if it is already
showing, restart its timer without animating it again.

Anchor:
- The text cursor: `_cursorRect`, if it was set since the latest focus-in.
- Otherwise the pointer (`global.get_pointer()`), if it is inside the focus window's frame rect.
- Otherwise the center of the focus window's frame rect.

Placement, in the work area of the monitor that contains the anchor:
- The card's left edge goes at anchor x − 20, and its top 8 below the anchor's bottom.
- If that doesn't fit, it goes above instead (bottom 8 above the anchor's top).
- Then clamp it 8 inside the work area. Round to whole px.
- Size comes from the content's preferred size, measured through the layout manager and theme node, as AGENTS.md
  says for uiGroup children, so Large Text grows the card.

### The nudge (look: mockup A)
- Card: width 360, padding 16 16 10 16, radius 24, the clipboard card's surface color, and the README popup shadow
  drawn by `lib/softShadow.js` (no St box-shadow).
- Row: a 40 circle with fill primaryContainer and a clipboard glyph 22 in onPrimaryContainer (reuse
  `edit-paste-symbolic`), a 14 gap, then a text column with gap 2:
  - Title: "Nothing to paste", 15 600, onSurface.
  - Body: "Copy text or an image first, then press Ctrl+V here.", 13.5, onSurfaceVariant. It wraps, with
    `text-align` set in CSS.
- Below the row, aligned to the end, 6 above: a text button "Clipboard history", 36 tall, radius 18, padding 0 14,
  primary text 14 600, and a hover fill of primary at 8%. Show it only when the history has items (pinned or
  recent). Clicking it hides the nudge and opens the existing Super+C clipboard popup at the pointer.
- Light and dark follow the existing dynamic color roles (`features/dynamicColor.js`), as the clipboard card does.
- It is top chrome (`Main.layoutManager.addTopChrome(actor, {trackFullscreen: true})`).
  It never takes key focus, so the app keeps typing focus. The button is reactive to the pointer only.
- Accessibility: the card has `accessible_role` NOTIFICATION, with an accessible name made of the title and the
  body, so Orca reads it.
- Motion: it appears with opacity 0→255 and scale 0.96→1 from the anchor side, over 200 ms
  `EASE_OUT_CUBIC`, and hides with a 150 ms fade. With animations off or reduced motion it appears and hides at
  once.
- It hides after **4000 ms**. Hover pauses the timer, and after a leave it stays at least 1000 ms more. Hover
  during the 150 ms hide fade cancels the fade (back to full opacity) and counts as a normal hover.
- It also hides at once when: the focus window changes, the text field loses focus, the clipboard becomes non-empty,
  `_cursorRect` moves (the user typed or clicked elsewhere), the session mode changes, or the feature is disabled.
- disable() destroys it and removes its timeout, eases, signals and the grab. The inputMethod accessors go back as
  described above.

### Tests
- Unit (`tools/run-unit-tests.sh`): blank clipboard detection from MIME types and text, no accessor installation
  when any input-method field has an own accessor or is non-configurable, the armed predicate covering each
  condition and the terminal, purpose and WM class exclusions, and placement math for below and above flips,
  clamping, rounding, and monitor choice at scale 1 and 2.
- Probe (`tools/probe/probe-ext/extension.js`, with an entry in `coverage.json`):
  1. With an empty clipboard and a zenity GTK 4 entry focused, a virtual Ctrl+V shows the nudge. Its top edge is
     8 below the caret rect, the "Clipboard history" button is hidden while the history is empty, and the entry
     stays empty.
  2. Copy text through the clipboard feature's paste path (`lib/insertText.js`): the grab is released before the
     virtual key, and the entry gets the text.
  3. A virtual Ctrl+V with a non-empty clipboard pastes, and no nudge shows.
  4. disable() then enable(): no leftover grab (Ctrl+V pastes when the clipboard is full), and
     `Object.getOwnPropertyDescriptor(Main.inputMethod, '_currentFocus')` is a plain data property.
  4b. After the clipboard popup's Clear all, a virtual Ctrl+V in the entry shows the nudge.
  5. No JS ERROR or CRITICAL lines, at `PROBE_SCALE=1`, `1.6666667` (2560x1600) and `2`.

## *Rev (2026-12-19)* Super+V opens clipboard history, Super+C the calendar (user request 2026-12-19)

**Why.** Win+V on Windows and Launcher+V on ChromeOS open clipboard history, so people already press Super+V for it.
GNOME gives Super+V **and** Super+M to `toggle-message-tray` (the calendar and notifications). Andromeda takes
Super+V for the clipboard and gives the calendar Super+C in its place. Super+M stays on the calendar (spec 151 gave
it back when Mira was cut). Earlier specs' "Super+C" for the clipboard (113, 128, this spec) means the clipboard
shortcut, now Super+V.

**Rule.** While `clipboard-shortcut` has `<Super>v` among its entries, Andromeda owns Super+V and GNOME's calendar key has
Super+C in its place. When the clipboard feature is turned off for good, or the user picks another clipboard
shortcut, GNOME's calendar key goes back to what it was. Someone who stored their own clipboard shortcut keeps it,
and nothing else changes for them.

### Keys
- `clipboard-shortcut` default `['<Super>c']` -> `['<Super>v']`.
- New state keys, no row, left alone by Reset all (like `voice-shortcut-taken` was):
  - `clipboard-took-super-v` (b, false): Andromeda removed `<Super>v` from `toggle-message-tray`.
  - `clipboard-added-super-c` (b, false): Andromeda put `<Super>c` into `toggle-message-tray` in its place.
- `glib-compile-schemas --strict --dry-run schemas/` passes.

### `lib/shellShortcuts.js` (new, moved code)
Move `parseAccelerator`, `hasAccelerator` and `shellShortcuts` out of `lib/retiredMira.js` unchanged, except that
`shellShortcuts(andromeda, skip = [])` also leaves out the Andromeda keys in `skip`. `uses(accelerator)` keeps
saying whether anything other than `toggle-message-tray` (and the skipped keys) has it. `lib/retiredMira.js` imports
them from there and behaves as before (`tools/retired-mira-test.js` passes unchanged).

### `lib/clipboardShortcut.js` (new; Gio only through its arguments, testable like spec 142's voiceShortcut)
`settings` is Andromeda's Gio.Settings, `shell` the `org.gnome.shell.keybindings` Gio.Settings (or null when the
schema or key is missing: then both functions do nothing), `uses` comes from `shellShortcuts(settings,
['clipboard-shortcut'])`. Entries are compared with `hasAccelerator` (so `<Super>V` and `<Mod4>v` match). V is
`<Super>v`, C is `<Super>c`, tray is `shell.get_strv('toggle-message-tray')`.

`syncShortcut(settings, shell, uses)`:
1. No entry of `clipboard-shortcut` equals V (so `['<Super>v', '<Super>x']` still owns V): if
   `clipboard-took-super-v` is set, run `giveBack`.
   Stop.
2. Tray lacks V: if `uses(V)`, apply the **fallback**. Otherwise change nothing. Stop.
3. Tray has V, but the key isn't writable or `uses(V)`: apply the **fallback**. Stop.
4. Build the new tray list: V's entry is replaced in place by C when the tray lacks C and `!uses(C)`; otherwise V is
   just removed. If the list would be empty, apply the **fallback** instead and stop (the calendar keeps its only
   key). Write the list, then set `clipboard-took-super-v`, and set `clipboard-added-super-c` when C was put in now,
   or when it was already set and the tray still has C (a retake must not forget Andromeda's C).
   Stock `['<Super>v', '<Super>m']` becomes `['<Super>c', '<Super>m']`.

**Fallback:** `clipboard-shortcut` becomes `['<Super>c']` when the tray lacks C and `!uses(C)`, otherwise `[]`.
(This is a user with something else on Super+V or a locked calendar key: they keep the old Super+C.)

`giveBack(settings, shell, uses)`, only when `clipboard-took-super-v` is set:
- Tray writable, tray lacks V and `!uses(V)`: if `clipboard-added-super-c` and the tray has C, V replaces that C in
  place; otherwise V goes first. If the result equals `shell.get_default_value('toggle-message-tray')`, `reset()`
  the key instead of writing it.
- Tray already has V (the user put it back): leave the list alone, C included.
- Then reset both state keys. If the write threw, log `Andromeda: could not give Super+V back: <message>` and keep
  the state keys, so the next give back tries again.

### Where it runs
- `features/clipboard.js` `enable()`: before `Main.wm.addKeybinding('clipboard-shortcut', ...)`, call
  `syncShortcut` once, then call it again on `changed::clipboard-shortcut` (Andromeda settings) and
  `changed::toggle-message-tray` (the shell keybindings Gio.Settings, created in `enable()`, both through
  `connectObject(..., this)`). The writes are idempotent, so the signals they cause end in step 1 or 2 doing nothing.
  This also repairs the Keyboard page's "Reset all", which puts V back on both keys.
- `disable()`: disconnect, then call `giveBack` **only when** `normalizeSessionMode(Main.sessionMode) === 'user'`
  and the extension isn't shutting down (`this._extension._shuttingDown`, as `features/notifications.js` checks):
  logout tears features down in user mode and must not move the keys.
  The clipboard feature runs in `['user']` only, so it is disabled on every screen lock (`_wantsFeature`); a lock
  must not move the keys. Turning off `clipboard-enabled` or the extension in the user session gives Super+V back.
- `lib/uninstall.js`: call `giveBack` next to `removeMira`, before Andromeda's keys are reset.
- No dconf writes on lock, unlock, logout, or a normal login after the first.
- `prefsShortcuts.js` Reset all: reset `clipboard-shortcut` after every other row, so the running sync never sees
  the clipboard back on V while another row (say Maximize) still holds V and falls back for good.

### Text
- `prefsPages.js` clipboard group and `lib/settingsIndex.js` subtitle: `Super+V opens recent copies at the pointer`.
- `lib/tipsCatalog.js` clipboard step: `Press Super+V where you want to paste.`
- `lib/shortcutCatalog.js` row for `toggle-message-tray`: title `Calendar and notifications` (was `Notifications`),
  and the same title wherever `lib/settingsIndex.js` names that row.
- `lib/whatsNew.js`, item in the release this ships in: title `Super+V opens clipboard history`, subtitle
  `Like Windows and ChromeOS. Super+C now opens the calendar and notifications`, icon `andromeda-paste-symbolic`.
- Tests that pin the old text or default (`tools/nudges-test.js`, `tools/andromeda-test/setupDialog.js`,
  `tools/tips-model-test.js` only if it asserts the default) follow. The nudge body already reads the live shortcut.
- `README.md`'s clipboard animation shows Super+C; it is re-recorded later (known limit, alt text stays with it).

### Tests
- `tools/clipboard-shortcut-test.js` (memory-backend Gio.Settings, like `tools/retired-mira-test.js`), in
  `tools/run-unit-tests.sh`: stock tray -> `['<Super>c','<Super>m']` + both flags; take then give back leaves the
  tray at its default (`reset`, no user value); tray `['<Super>v']` with C used elsewhere -> fallback, tray untouched;
  a custom shortcut on Super+V -> clipboard `['<Super>c']`; locked tray -> fallback; stored clipboard `['<Super>c']`
  -> nothing changes; user put V back on the tray -> give back leaves it and clears the flags; `<Mod4>V` counts as V;
  a second `syncShortcut` writes nothing.
- Probe step `clipboardSuperV` (entry under `clipboard` in `tools/probe/coverage.json`): after enable the probe
  shell's tray is `['<Super>c','<Super>m']` and `clipboard-took-super-v` is true; a virtual Super+V opens the
  clipboard popup; a lock/unlock cycle leaves the tray as it is; setting `clipboard-enabled` false puts the tray back
  to its default, and true takes it again. No JS ERROR or CRITICAL.

### Known limits
- While the extension is off but installed, GNOME's own Super+V is back; nothing is lost.
- A user who adds Super+V to the calendar in GNOME Settings while the clipboard has it gets it taken again; they
  change the clipboard shortcut on Andromeda's Keyboard page instead (the recorder's Replace does that).
- If another shortcut takes Super+V while the clipboard owns it (only possible outside Andromeda's recorder), turning
  the clipboard off can't put V back and clears the flags; the calendar keeps Super+C and Super+M. Rare; not retried.
- Review 2 (2026-12-19), rare, recorded instead of fixed:
  - A user who also gives the clipboard Super+C, then turns clipboard history off and on, can end up with Super+C on
    both the clipboard and the calendar (the sync skips the whole clipboard key when checking C).
  - The fallback replaces the whole clipboard list, so a second clipboard shortcut (say Super+X) is lost when
    something else takes Super+V in GNOME Settings.
  - Moving Super+V from the clipboard to another action with the recorder's Replace clears the clipboard first; the
    running sync may give V to the calendar before the other action saves it, so both hold Super+V.
  - Turning off another extension that loaded before Andromeda tears Andromeda down and up again: Super+V goes to
    the calendar and back (two extra dconf writes; the end state is right).

## *Rev (2026-12-21)* Old standalone Tote files leave the Files menu (user request 2026-12-21)
- The standalone Tote extension from before Andromeda left `~/.local/share/nautilus-python/extensions/tote.py` (a
  "Pin to Tote" item in the Files menu) and the Files scripts "Pin to Tote" / "Unpin from Tote". They write
  `~/.local/share/tote/pins.json`, which Stash never reads, so the item showed next to "Pin to Stash" and did nothing.
- Every Files integration sync and uninstall removes them, along with tote.py's `__pycache__` bytecode, when their bytes
  match the known standalone copies (SHA-256 in `LEGACY_CHECKSUMS`). Edited copies stay.
- A matching standalone `tote.py` counts as a Stash opt-in, like the old Andromeda pin scripts, so "Pin to Stash"
  takes the place of "Pin to Tote".
- Test: `tools/uninstall-test.js` with the exact old files in `tools/fixtures/standalone-tote/`.
- Known limit (Codex review 12-21): Files loads its Python providers at startup, so a Files window already open when
  the cleanup runs keeps "Pin to Tote" until Files restarts. The cleanup runs when Andromeda starts at login, before
  Files is open, so this needs Stash turned on mid-session with Files open, the same as "Pin to Stash" appearing.

## *Rev (2026-12-21, password rows)* Password rows: dots, an eye to reveal (user lifted the freeze for this one item, 2026-12-21)
The user lifted the v58 feature freeze for this one item, after a GNOME developer's clipboard design. Mockups A + B
(user picked 2026-12-21; C, a separate "Current clipboard" section, and GNOME's edit pencil were not picked):
https://claude.ai/artifact/PiNDkLR2i1B75iR5V9mt13. Before this rev nothing set `sensitive`, so a KeePassXC password
showed in history as plain text.

### What counts as a password
- A copy whose MIME types include `x-kde-passwordManagerHint` (compared case-insensitively, the same check as
  `features/agentAccess.js` `_readClipboard`) and that is read as text. Its presence is enough; the value isn't read.
  KeePassXC sets it; other password managers may not. Nothing is guessed from the text.
- `_readClipboard` marks the text item `sensitive: true`. If an entry with the same hash is already in recent history,
  that entry becomes `sensitive: true` (and moves to the top as today). A pinned entry with the same hash is left as it
  is (known limit). An image or file copy with the marker is handled as today.

### Storage
- Password entries live only in the in-memory recent list. They are never pinned, never written to `pins.json` and
  never returned by `getClipboardEntries()` (both lists leave them out, so the desktop widget, Quick Insert and probes
  never see them). `copyClipboardEntry()` keeps its `sensitive` refusal.
- `disable()` (lock screen, logout, extension off, clipboard off) removes every sensitive entry from `clipboardItems`;
  `newestClipboardHash` (it holds the text) is kept only when it names a pin or entry that survives, else `null`
  (review 2: a removed password row's hash outlived the lock). `enable()` reads the clipboard once when it carries the
  marker, so a password the password manager still holds after unlock comes back as a password row (review 1).
- New export `isClipboardSecret(text)`: true when an in-memory sensitive entry has hash `text:${text}`, or while the
  clipboard holds a password: a module flag set on each clipboard owner change (marked copy, or Andromeda copying a
  sensitive entry back) and cleared by the next owner change, an empty clipboard, or turning clipboard history off.
  It outlives the row and the lock screen (review 1). `features/agentAccess.js` `_readClipboard` refuses with
  `NO_CLIPBOARD` when it returns true for the text it read, so a password Andromeda copied back (plain `set_text`,
  no marker) is not handed to an agent either.

### Row look (mockups A and B)
- `clipboardRowText()` (`lib/clipboardRows.js`) gets `{revealed = false}`: for `item.sensitive` it returns
  `{kind: 'secret', title: revealed ? <same text preview as a text row> : '●●●●●●●●' (eight U+25CF, always eight,
  whatever the length), detail: 'Password'}`. Link detection is skipped for secrets.
- `LEAD_ICONS.secret = 'dialog-password-symbolic'`, the same 32 px round lead as other rows.
- Detail line: "Password" in the usual `andromeda-clipboard-detail` style. When the row is the newest, the "Ctrl+V"
  tag sits on the same line, right of "Password", with 8 px between them (mockup A), not on a line of its own.
- Eye button: an `St.Button` with style `andromeda-clipboard-action` (32 px round, the existing hover/focus/active
  tints), a 16 px icon `view-reveal-symbolic` while hidden and `view-conceal-symbolic` while shown,
  `accessible_name` and tooltip (the panel's `HoverTooltip`) "Show password" / "Hide password". It is always visible,
  reactive and focusable: hover doesn't gate it. It goes in the actions strip between Remove and the end slot, so on
  hover the strip reads Remove, Eye, keycap (LTR; mirrored in RTL).
- No pin on password rows: the pin button isn't created, `view.pinEnabled` is false and `_togglePin` ignores a
  sensitive item. The end slot holds only the keycap when the row has a number.
- The copy area gets style class `andromeda-clipboard-secret-row`: padding-right 84px (LTR) / padding-left 84px (RTL),
  in place of the 48px `andromeda-clipboard-numbered` padding, so text never runs under the eye or keycap.
- Clicking the row, Enter or its number key copies and pastes the password exactly as for a text row, without
  revealing it.

### Reveal
- Reveal is per row and per menu open: `content.shownSecrets`, a Set of hashes. The eye toggles the hash, then
  updates that row's title, icon, accessible name and tooltip in place (no rebuild). A refresh while the menu is
  open keeps the state; closing the menu (the panel menu or the Super+V popup) clears the Set.
- Accessible name of the copy button: hidden → "Password, hidden. <number hint>"; shown → "<text>. Password.
  <number hint>" (number hint as today).
- Keyboard: Tab and Left/Right reach the eye like any row button (the Tab stops list takes Copy, Remove, Eye for
  password rows; today it drops index 2 when `pinEnabled` is false, so it has to change). Space/Enter on the eye
  toggles it.

### Tests
- `tools/clipboard-rows-test.js`: `clipboardRowText` for a sensitive item hidden (eight dots, detail "Password", kind
  `secret`, not a link even for an `https://` text) and revealed (the text).
- Probe step `clipboardPasswords` in `tools/probe/probe-ext/steps/clipboard.js` (listed under `clipboard` in
  `tools/probe/coverage.json`, with `secs`): a `Meta.SelectionSource` subclass offering
  `text/plain;charset=utf-8` and `x-kde-passwordManagerHint` (content `secret`) owns the clipboard; then the newest
  history entry is sensitive; `getClipboardEntries()` doesn't contain it; the open menu's row title is eight dots and
  no label in the menu contains the password; the row has no pin and its eye is visible without hover; clicking the
  eye shows the text and clicking again hides it; closing and reopening the menu shows dots; `_togglePin` on it adds
  no pin; `isClipboardSecret(password)` is true; the feature's disable/enable cycle leaves no sensitive entry. No JS
  ERROR or CRITICAL. Run at scale 1, 1.667 and 2.

### Known limits
- Only password managers that set `x-kde-passwordManagerHint` (KeePassXC does) get password rows; others show as text.
- Andromeda copies a password back as plain text (St can't add the marker), so the password manager's own clipboard
  clear-out timer no longer applies to that copy; other clipboard managers may keep it.
- A text that is already pinned stays a visible pin when the same text is later copied as a password.
- Codex review 1 (2026-12-21), rare: a Quick Insert popup already open while the same text is copied from a password
  manager keeps showing and pasting its cached plain row until its results refresh.
- Codex review 2 (2026-12-21), rare:
  - A password copied back from history whose row was then removed loses its secret flag when Quick Insert's
    clipboard-fallback paste restores it (the restored owner reads as plain text), so an agent read could return it.
    Needs that whole sequence plus an agent clipboard read.
  - Owner changes while the feature is off (lock screen) aren't seen: if another program replaces the password
    during lock, agents are refused the new text until the next copy. Refusal only, nothing leaks.

## *Rev (2026-12-21, Swoop Share)* Send a history row with Swoop Share (user lifted the freeze for this one item, 2026-12-21)
Until now Swoop Share could only send the current clipboard text, from Quick Settings (spec 59).

- **Button:** `andromeda-clipboard-action` (32 px round) with the 16 px `andromeda-quick-share-symbolic` icon, accessible name and
  tooltip "Send with Swoop Share". It sits between Remove and the end slot (Remove, Swoop Share, Pin; mirrored in RTL) and shows
  with Remove, on hover or keyboard selection. Left/Right and Tab reach it in that order.
- **Which rows:** text and links, images, and files when every URI is a local `file://` one with a UTF-8 name and there are at most 1000.
  A link to a file sends that file. Password rows
  and whitespace-only text have no button. No row has one while the Swoop Share feature is off (`quickShareAvailable()`).
- **Click:** a row whose file is missing does nothing, as when copying it. Otherwise the menu closes and the usual send panel opens
  with the item; it takes the key focus when the button was pressed from the keyboard. The clipboard and history don't change.
  A refusal (another send open, fullscreen, overview) is silent, as for Stash; an open send panel comes to the front.
- **What is sent** (`lib/clipboardShare.js`): text unchanged through `SendText`; files by path; an image as
  `Copied image <date> <time>.<ext>`, written 0600 to `$XDG_RUNTIME_DIR/andromeda/clipboard-share/`. The next shared image
  replaces it. Nothing is written when another send is already open.
- **Tests:** `tools/clipboard-share-test.js` and probe step `clipboardShare` (scales 1, 1.667 and 2).

### Known limits
- The send panel opens on the primary monitor, also when the history popup is on another one (as for Stash and the desktop).
- Turning Swoop Share on or off while the menu is open changes the buttons at the next list update.
- The last shared image (20 MB at most) stays in the runtime folder until the next one, or until the user's last login session ends.
- Codex review (2026-12-21), rare: if another send opens in the moment an image is being written, this send is refused after
  the new image has replaced the last one. A send already prepared isn't affected.
