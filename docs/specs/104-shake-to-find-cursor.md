# Spec 104: Shake to find cursor

**User request (2026-11-30):** KDE Plasma 6's "Shake cursor to find it": shake the pointer and it grows
for a moment so you can spot it, then shrinks back. It clashes with Glint's wiggle (both fire on the same
gesture), so while this feature is on, Glint's Wiggle to start is off.

**User choices (2026-11-30):** grows up to **3x**, no size setting. Runs in the session and on the
**lock screen**; not on the login screen (GDM copy on hold, see `gdm-install-hold`).
**On by default (user, 2026-11-30):** shake is the default whenever the user hasn't opted into Glint's
wiggle: they skipped or never finished Glint's onboarding, or answered Don't allow. Only Allow on Glint's
wiggle screen (or turning shake off by hand) gives the gesture to Glint.

**Public reference:** KWin's `shakecursor` effect (Plasma 6.1+) hides the real cursor and draws its own
enlarged copy while the shake lasts, growing with the shake and easing back when it stops. GNOME's stock
Magnifier does the same hide-and-draw for its zoomed pointer (`ui/magnifier.js`: `MouseSpriteContent`,
`hideSystemCursor`/`showSystemCursor`). We follow the stock Magnifier's APIs; no KWin code is ported.

## Rev 2 (2026-12-01): up to 5x

**User request:** "Instead of 3x, lets do 5x. Keep the existing mechanisms as is." Only the cap changes
from 3x to **5x**: trigger 2x, +0.25x per further qualifying reversal (12 more reversals reach 5x),
same easing, hold and shrink; reduced motion jumps to 5x. Where Rev 1 below says 3x, read 5x.
The copy scales the current sprite texture, so it is softer at 5x than at 3x (see Not in scope).
While another monitor is in fullscreen, the enlarged copy is clipped to the pointer's monitor so it never
paints over that fullscreen window (fullscreen guard; at 5x an arrow reaches ~100 px past the pointer).
The copy stays the top child of `uiGroup` while it shows: chrome added during the effect (a modal dialog's
Lightbox, a popup) or existing chrome raised during it (the volume OSD) would otherwise draw over it.
`notify::last-child` on `uiGroup` (connected only while shown, covers adds and restacks) and pointer motion
queue the per-frame later, which raises the copy if it isn't the last child. Never restack
from the signal itself (it can fire inside another actor's map).

## Behavior

- **Trigger:** the same wiggle gesture Glint uses (`lib/wiggleDetector.js`), at fixed level 2 (Medium:
  mouse 4 reversals of ≥32 px within 200 ms per stroke; touchpad table for touchpads). No sensitivity row.
  Mouse and touchpad only (a tablet pen has its own sprite in Mutter).
- **Grow:** on trigger the cursor eases from 1x to **2x** in 200 ms (`EASE_OUT_QUAD`). Every further
  qualifying reversal while it's enlarged adds 0.25x, capped at **3x**, each step easing in 120 ms. So a
  short shake gives 2x and a sustained shake reaches 3x after four more reversals (Rev 2: 5x after twelve).
- **Hold and shrink:** it stays at its size while reversals keep coming. 500 ms after the last
  qualifying reversal it eases back to 1x in 300 ms (`EASE_IN_OUT_QUAD`), then the real cursor shows again
  and the copy hides. Ordinary pointer motion after the shake doesn't extend the hold.
- **Clicks and drags work normally throughout:** the copy is non-reactive and the real pointer keeps its
  position and focus. A button press during the effect does not end it. Detection ignores presses and
  grab ops the way Glint's does (`ignore()` on press/release and `grab-op-begin`/`-end`).
- **Cursor shape:** the copy shows whatever the real cursor shows (arrow, I-beam, hand, client cursors)
  and follows `cursor-changed` while enlarged.
- **Reduced motion:** with `org.gnome.desktop.interface enable-animations` off, it jumps to 3x on
  trigger, holds as above, and disappears without easing.

### When it does nothing (or ends at once)
End immediately (no shrink ease) and restore the real cursor when any of these is true; don't start
while they hold:
- the monitor under the pointer is in fullscreen (`monitor.inFullscreen`, `in-fullscreen-changed`):
  fullscreen guard, keeps direct scanout for games and video;
- the tracker has no sprite (`get_sprite()` null) or reports a sprite at most 2 px wide or tall
  (a client hid its cursor);
- the pointer becomes invisible (`visibility-changed`, `get_pointer_visible()` false: typing or touch hid it);
- GNOME's Magnifier (Zoom) is active (`Main.magnifier?.isActive()`): it already draws its own pointer;
- Glint's overlay is open (shown with Super+G while this is on): its sparkle rides the real cursor;
- `monitors-changed` fires, or the feature is disabled or turned off.

## Implementation

### New key and prefs row
- `cursor-shake-enabled` (b), default **true**, summary "Shake the pointer to make it bigger for a
  moment".
- **One-time upgrade step** (`extension.js` `enable()`, before features are enabled, `user` mode only):
  if `cursor-shake-enabled` has no user value (`get_user_value()` null) and `magic-pointer-wiggle`'s
  user value is `true` (the user already chose Allow in Glint setup, or turned Wiggle to start on), set
  `cursor-shake-enabled` to false. After that the key has a user value and the step never runs again.
  A default or `false` wiggle value leaves shake on.
- Prefs: a new group **Cursor** on the Glint page (the only pointer page; `input-mouse-symbolic`),
  above the Glint group, with one switch **Shake to find cursor**, subtitle "Shake the pointer to make it
  bigger for a moment. Turns off Wiggle to start in Glint".
- Settings search (`lib/settingsIndex.js`): an entry for the new switch on page `glint`, keywords
  `['cursor', 'pointer', 'shake', 'find', 'mouse', 'kde']`.

### Glint wiggle off while shake is on
Outside Glint setup, never rewrite `magic-pointer-wiggle`; turning shake off brings back whatever the
user had.
- `features/magicPointer.js`: feed the detector only when `magic-pointer-wiggle` is true **and**
  `cursor-shake-enabled` is false; `reset()` on `changed::cursor-shake-enabled`.
- Prefs: while `cursor-shake-enabled` is on, the Wiggle to start switch and the Cursor wiggling
  sensitivity row are insensitive, and Wiggle to start's subtitle reads "Off while Shake to find cursor
  is on". Keep both live from `changed::cursor-shake-enabled` (disconnect on row destroy, like the
  existing rows).
- Settings search: add a negated form to `requires` so an entry can require a boolean key to be
  **false**: `'!cursor-shake-enabled'` (parse it next to the existing `key=value` form in
  `features/appDrawer.js` `sensitive()`). Add it to `wiggle-to-start` and `wiggle-sensitivity`.
- Glint setup (`features/magicPointerSetup.js`) still always shows the wiggle screen (3), so the user
  can pick Glint's wiggle there. **Allow** sets `magic-pointer-wiggle` true **and**
  `cursor-shake-enabled` false, then goes to the try screen (4) as now. **Don't allow** sets
  `magic-pointer-wiggle` false and `cursor-shake-enabled` true. Skipping or quitting setup before
  screen 3 changes neither key. Write the shake key before the wiggle key so Glint's detector never
  runs with both on. Run Glint setup again asks again the same way.
- Extension guard (`lib/extensionGuard.js`): `wiggle@mechtifs` ("Wiggle", a GNOME shake-to-find
  extension) duplicates this feature too. Block it while Glint's wiggle is on **or** shake is on: add
  an `anyKeys: ['cursor-shake-enabled']` field (blocked when every `keys` is true or any `anyKeys` is
  true), include `anyKeys` in `FEATURE_KEYS`, set its `has` to `'cursor wiggle features'`, and add
  `'cursor-shake-enabled': {page: 'glint', title: 'Shake to find cursor'}` to `PREFS_FALLBACK`. The
  notice names each switch the user needs to turn off and links to Shake to find cursor when both
  gestures are enabled.

### Feature: `features/cursorShake.js`, `CursorShakeFeature`
- `extension.js` FEATURES: `['cursor-shake', ['cursorShake.js', 'CursorShakeFeature'], ['user',
  'unlock-dialog']]`, gated on `cursor-shake-enabled`. Constructor only stores state; `enable()`
  connects, `disable()` undoes everything.
- **Detection** (always connected while enabled; event driven, never polled): its own `WiggleDetector`
  at level 2, fed exactly like `magicPointer.js` does: cursor tracker `position-invalidated` → at most one
  `Meta.LaterType.BEFORE_REDRAW` later per frame → `global.get_pointer()` divided by
  `scale_factor` → `feed()`. Same press/grab/device/keymap resets. The pointer's button modifier mask
  also suppresses detection during drags over Wayland clients.
- **Growth signal:** `WiggleDetector` gets an optional constructor option `{cooldownMs}` (default
  1000, Glint unchanged) and emits `'reversal'` each time `_chain` grows past 1 (a qualifying
  reversal), before the trigger check. Shake uses `cooldownMs: 0` and listens to `'triggered'` to start
  and `'reversal'` while enlarged to grow and extend the hold. Keep the pure state machine (size steps,
  hold, shrink timing) in `lib/cursorShake.js` with no Shell imports so it can be unit tested.
- **Copy of the cursor:** a plain `Clutter.Actor` (`reactive: false`) with a `Clutter.Content`
  registered like the Magnifier's `MouseSpriteContent` (a `Clutter.TextureNode` per paint), content
  scaling filters `TRILINEAR`/`LINEAR` so 2–3x stays smooth. Texture from
  `cursorTracker.get_sprite()`, hotspot from `get_hot()`, sprite scale from `get_scale()` (Mutter 51 has
  it; the stock Magnifier still guesses with `_textureScale()`, don't copy the guess).
  - Size it once per sprite so that **at 1x it exactly covers the hardware cursor** in stage coordinates,
    at every display scale (see Testing). A square sprite larger than `cursor-size` with `get_scale()`
    of 1 uses `cursor-size` as its logical side and scales its hotspot by the same ratio.
  - Magnify with `scale_x`/`scale_y` around a pivot at the hotspot, and place it with
    `translation_x`/`translation_y` so the hotspot sits on `global.get_pointer()`, rounded to whole
    physical px. Transforms only: never resize or `set_position` per frame (no relayout).
  - While shown, follow the pointer from the same per-frame later as detection.
  - Parent: `Main.layoutManager.uiGroup`, created hidden in `enable()` (unparented `hide()` first, then
    add), raised to the top with `set_child_above_sibling(actor, null)` each time it shows, so it is
    above popups, modal dialogs and the lock screen. Not `addChrome` (no input region, no struts).
    Give it a persistent accessible state if it's ever an St actor (AGENTS.md Atk rule); a plain
    `Clutter.Actor` is fine. Never call `get_preferred_*` on it outside layout.
- **Hiding the real cursor** (exactly the Magnifier's pairing): on start
  `global.stage.get_context().get_backend().get_default_seat().inhibit_unfocus()` and
  `cursorTracker.inhibit_cursor_visibility()`; on end `uninhibit_cursor_visibility()` and
  `uninhibit_unfocus()`. Track each with a boolean so they are always paired, including in
  `disable()` and every early end. Never force Mutter's software cursor.
- **Unredirect:** `global.compositor.disable_unredirect()` on start, `enable_unredirect()` on end,
  paired by a boolean, also in `disable()`.
- `cursor-changed` and `visibility-changed` are connected only while the effect runs.
- `disable()`: remove the later and any GLib/ease timeline, end the effect (cursor shown, inhibits and
  unredirect released), destroy the actor, disconnect everything.

## Testing
- Unit: `tools/cursor-shake-test.js` for `lib/cursorShake.js` (trigger → 2x; four reversals → 3x cap, Rev 2: twelve → 5x;
  hold 500 ms then shrink; reduced motion jumps) and `tools/wiggle-detector-test.js` additions for
  `'reversal'` and `cooldownMs` (Glint's default behavior unchanged). Run
  `tools/run-unit-tests.sh && tools/lint.sh` and `glib-compile-schemas --strict --dry-run schemas/`.
- Probe step `cursorShake` (add it and the new files to `tools/probe/coverage.json`): with defaults
  (shake on), a virtual-pointer shake over a client window shows the copy and
  inhibits cursor visibility; its scale reaches 3x (Rev 2: 5x) after a sustained shake; ~800 ms after the shake
  the copy is hidden and visibility is no longer inhibited. The same shake with a button held over
  the client leaves the copy hidden. With shake on and Glint enabled, the same shake doesn't open
  Glint; with shake off it does. Turning the key off mid-effect restores the cursor.
  The copy's 1x stage rect matches the hardware cursor's size (cursor-size for the theme arrow, ±1 px)
  at `PROBE_SCALE=1`, `1.6666667 MONITOR=2560x1600` and `2`, with cursor sizes 24 and 32. A fullscreen
  client window on the pointer's monitor: no effect, unredirect never disabled. `SESSION_MODE` lock:
  works over the lock screen.
- Live (user, after logout/login): shake over the desktop, a GTK app, a browser text field (I-beam)
  and a fullscreen video; check it at 1.667 on the laptop and 1.5 on the AW2725Q.

## Not in scope
- Another visibility inhibitor added during the ~1 s effect (e.g. the session-exit shield) isn't detected because Mutter 51 only exposes the combined visibility.
- Crisp re-rendering at the larger size: Mutter doesn't tell the Shell which shape a client asked for,
  so the copy scales the current sprite (slightly soft at 3x, like the stock Magnifier).
- A client's square cursor sprite with a reported scale of 1 and a side larger than `cursor-size` is
  treated as a theme cursor and starts at `cursor-size`. Mutter 51 doesn't expose the rendered cursor rect.
- A click over a Wayland client whose press and release both fall between pointer samples doesn't
  reset the detector because Clutter filters never see those events.
- A size or sensitivity setting; the login screen.

Unit-test the upgrade step's rule (no user value + wiggle user value true → off; wiggle default or
false → unchanged) with a fake settings object; keep the rule a small pure function.
