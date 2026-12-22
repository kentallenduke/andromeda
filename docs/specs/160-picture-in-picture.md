# Spec 160: Picture-in-Picture

User, 2026-12-22: lifted the feature freeze for this one item. A browser's Picture-in-Picture (PiP) window stays on top and shows on
every desk without the In Picture extension, in Brave Origin, Brave, Chrome, Chromium and Firefox. Two fingers resize the window. While they
twist, it tilts with them, and it goes back upright when they let go, as on Android.

Key `picture-in-picture-enabled` (default on), row "Picture-in-Picture". Off, nothing here runs.

## Which windows

`isPictureInPictureWindow(window, listWindows)` checks a `NORMAL` window that isn't one of our hidden player windows. It accepts English titles from
any app (`isPictureInPicture()`, spec 145) and translated titles from known browsers. Spec 145's shadow uses the same match.
- Only a translated title with no window class, sandboxed app ID or GTK application ID needs a window list. In that case, check the IDs of other
  windows in the same process. Chrome 159 sets `google-chrome` on the main window and leaves all three IDs empty on the video.
- Chromium's title is `Picture in picture`, Firefox's `Picture-in-Picture`. Both create the window untitled and set the title right after;
  Firefox sets it before its app ID. So check on `window-created`, `notify::title`, `notify::wm-class` and at `first-frame`.
- Once matched, a window stays matched until it unmanages.
- Mutter gives no language-independent sign that this is a video. The window is `NORMAL` and has no parent or special tag.
- Translated titles: `lib/pictureInPictureTitles.js`, 108 titles, from the 68 locale packs of Brave Origin 159.1.101.67 (every Chromium-based browser shares this
  string) and `pictureinpicture-player-title` in github.com/mozilla-l10n/firefox-l10n at fa9d935f8290 (98 locales; the others show English).
  Compared without case, and with spaces and hyphens alike.
- Known limit: a Chromium-based browser that words the title itself (Edge and Opera might) isn't matched in that language.

## A. On top, on every desk

- Wait for `map` before matching a new window: `make_above()` raises, and Mutter only stacks a Wayland window when it is first shown (CRITICAL otherwise).
- On a match: `make_above()` and `stick()`, each only when the window isn't already in that state.
- If the user turns Always on Top or Always on Visible Workspace off for a window (`notify::above`, `notify::on-all-workspaces`, not
  caused by us), it stays off for that window.
- Turning the feature off undoes only what it set and the user hasn't changed since. Windows already open when it turns on are matched too, but
  not moved.
- The feature lives in `user` and `unlock-dialog`, so locking doesn't undo or repeat anything. No gestures while locked.
- PiP windows never tile: dragging one to an edge, a corner or the layout picker only moves it, and no snap preview shows (`_canTile()` in
  `features/windowTiling.js`, which also covers the tiling shortcuts).

## B. Where it opens

- Before it is first shown if possible, otherwise at `first-frame`: bottom right of the work area, 16 px from both edges, at the size the browser chose.
  Use the monitor of the window that was focused when it was created.
- After the user has moved or resized one, the next opens at the same corner, distance and size. Key `picture-in-picture-placement` holds the nearest corner,
  its two distances and the frame's diagonal, all in logical px. The size keeps the new video's own shape and always fits the work area. No migration.
- Save at the end of a move or resize grab and of a pinch, never while fullscreen or maximized.
- A second PiP window while one is open gets A and C but keeps the browser's own place, and doesn't save its placement.
- If the window takes focus as it opens (Firefox does), focus goes back to the window that had it, when that window is still on the current desk.
  Only once, at opening; clicking the video later focuses it normally.

## C. Two fingers resize and tilt

Values from AOSP `android-17.0.0_r2`, `libs/WindowManager/Shell`: `common/pip/PipPinchResizingAlgorithm.java`,
`pip2/phone/PipPinchToResizeHandler.java`, `pip2/phone/PipResizeGestureHandler.java`.

| | |
|---|---|
| Scale | finger distance / start distance, about the window's center |
| Past the smallest or largest size | only 0.25 of the excess shows |
| Move | the window follows the point between the fingers |
| Tilt | `0.4 * 45 * ((min(abs(a) / 45, 1) - 1)^3 + 1) - 5` degrees, at least 0, in the direction of `a` (at most 13) |
| Starts | when a finger has moved past the touch slop; measured from there |
| A third finger | cancels, back to the old size and place |
| Settle | 250 ms to upright and to the final size and place |

- Smallest: long side 240 px. Largest: fits the work area with 16 px around it. The final place is inside the work area too.
- During the gesture only the window actor is transformed (scale, translation, `rotation_angle_z`, pivot at the frame's center). The app gets one
  `move_resize_frame()` at release. At its `size-changed`, set the transform so nothing jumps, then ease to identity. If the size doesn't change,
  or no `size-changed` comes within 300 ms, ease from where it is. The browser may choose another size; keep what it commits.
- The angle is never kept.
- With animations off there is no tilt and no easing; the resize still follows the fingers.
- **Touchscreen:** listen for `captured-event::touch` on `global.stage` only while a PiP window exists, and act on touches whose event actor
  is inside the PiP window's actor. A listener on the window actor gets nothing: Clutter only sends events to reactive actors. At the second finger, take
  `global.stage.grab(global.stage)`, which also makes Mutter cancel the browser's touches; dismiss it when the last finger lifts. Return
  `EVENT_PROPAGATE` before the grab, so taps and one-finger drags stay the browser's.
- **Touchpad:** `captured-event::touchpad`, type `TOUCHPAD_PINCH` with 2 fingers over the PiP window. `get_gesture_pinch_scale()` is absolute since
  the start, `get_gesture_pinch_angle_delta()` is per event, and `get_gesture_motion_delta()` moves the window.
- Not while the overview shows, locked, another grab is active, the window is fullscreen or maximized, or a window animation runs on it.
- Cancel, with every transform and grab removed: unmanaged, disable, overview showing, lock, `monitors-changed`, `TOUCH_CANCEL`, touchpad `CANCEL`,
  fullscreen.
- Corners stay round and the shadow stays while tilted. `placeCorners()` returns null for a window that isn't upright, so the corner copy stops
  there; an effect that redirects the window outside the corner effect keeps it upright inside (as the magic lamp does). Only while the angle isn't 0.

Known limit: once a one-finger drag has become a window move, Mutter owns the touches, and a second finger does nothing until it is lifted.

## D. Settings and In Picture

- Appearance → Desktop layout, after Window suggestions: `Picture-in-Picture`, subtitle
  `Keep floating videos on top and on every desk, and resize them with two fingers`. Also in `lib/settingsIndex.js`.
- In Picture (`in-picture@filiprund.cz`) moves from `COMPATIBLE_EXTENSIONS` to `BLOCKED_EXTENSIONS` in `lib/extensionGuard.js` with
  `has: 'Picture-in-Picture'`, `keys: ['picture-in-picture-enabled']`. Spec 77 follows.
- **Existing setups:** the guard turns In Picture off and says so. Its settings and its files stay as they are, and nothing is imported: with our switch off it can be
  turned on again and works as before. A video open at that moment stays open, on top and on every desk: In Picture takes both states away as it stops, which
  doesn't count as the user's choice, and Andromeda puts them back. The placement we remember is a corner, two distances and a size, kept only on this computer.

## Checked with a prototype (2026-12-22, headless Shell 51.2, scale 1)

Brave Origin and Firefox 162 (Flatpak), simulated touches: both accepted the exact size asked for (284x160 → 473x267 → 284x160; 455x256 → 758x427 →
455x256), tilted, and `size-changed` came within 50 ms. A click on the video afterwards paused it in Brave Origin. Mutter 51.1 sends
touchpad pinches to both the app and the Shell (`meta-wayland-pointer.c`); a test Shell can't simulate them.

## Files

`lib/pictureInPicture.js` (pure math: tilt, scale limits, placement; no St, Clutter, Meta or Shell import), `features/pictureInPicture.js`,
`tools/picture-in-picture-test.js`, `tools/probe/pictureInPicture.js`.
Check: `gjs -m tools/picture-in-picture-test.js`, probe step `pictureInPicture`.

## Checked with real browsers (2026-12-22, private profiles, headless Shell, scale 1)

Brave Origin 159.1.101.67, Brave 1.101.68, Chrome (current stable), Chromium 159.0.8154.107 and Firefox 162 (Flatpak); in German: Brave Origin, Chrome and Firefox 162.0.2.
Opening place, focus, on top of a maximized and a fullscreen window, next desk, edge drags, reopening in place, the switch off and on. Two-finger resize and twist in all but
German Brave Origin; a click still pauses the video after a pinch in Brave Origin, Brave, Chrome and Chromium (Firefox's playback state can't be read from outside).
Not covered by a machine: a real touchpad and touchscreen.

Handover, with a private copy of In Picture 14 and an open Brave Origin video: turning this feature on turns In Picture off and keeps the video on top, on every desk and in place; turning it off releases the
video; In Picture can then be turned on again and takes the video over.

## Known limits

- With Window suggestions and the divider placeholder both off, or Andromeda's tiling off, GNOME's own Super+Left/Right can still tile a focused video. Edge drags are corrected.
- Turning Picture-in-Picture on in the moment between a video window's creation and its first frame can log one harmless Mutter `stack_position` CRITICAL.
- If the user pinned a video to all desks while the feature was off, moved it to a second monitor, and then turns the feature on and off there, that pin is lost: Mutter
  doesn't say whether "on all desks" comes from the monitor or the user.
