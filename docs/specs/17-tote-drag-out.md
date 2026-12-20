# 17 Tote drag-out

Board: "Proposed — tote (Googlebook style)" (look unchanged). Files: `features/tote.js`,
`tote-drag.js` (new surface mode, existing window mode kept), `stylesheet.css` (hover state
only), probe steps + `tools/probe/drop-target.js`. Depends on 08.

## Problem
Dragging a Tote item into an app (Files, a chat, a document) takes two drags: GNOME Shell
can't start a Wayland drag, so `_dragOut()` closes Tote and opens a small GTK window under the
pointer that the user must press and drag again.

## What the spike found (2026-10-31, headless shell, scratchpad `spike/`)
- A Wayland drag can only start from a button press the client itself received.
- Handing a held press to a client fails: a virtual device can't release a button another
  device pressed (Mutter counts per device), and pointer focus doesn't move while a button is
  held, so an injected press never reaches the helper.
- **Works:** a GTK window whose `MetaWindowActor` is lifted above the shell UI over the item
  receives the physical press itself; GtkDragSource starts a real drag and the drop arrives in
  another app (`target: drop file:///etc/hostname`). One continuous drag.
- **Fails under a modal grab:** while Tote holds its `Main.pushModal` grab, the shell takes
  the press (also with the window actor inside the grab actor).

## Behavior
1. **Surface helper.** When Tote opens (user session, animations or not), start
   `gjs -m tote-drag.js --surface` and reuse that process if Tote reopens before its 10 s expiry.
   Each process maps one undecorated window once, with a fully transparent background, no
   content and an initially empty input region. It stays GTK-mapped for the entire process;
   disarm and close clear its input region without hiding or unrealizing it. The shell parks
   its actor in `window_group` with zero opacity and an empty clip, excluding painting and
   picking while disarmed or closed. Arming restores the clip, uses opacity 1 and enables the
   full input region. At expiry (within 10 s after Tote closes), or on disable or lock,
   the shell returns the actor to `window_group`, keeping zero opacity and an empty clip,
   then closes stdin. On EOF the helper flushes stdout and exits directly without GTK teardown;
   the compositor cleans up the surface on client disconnect, even if overview is still open.
   An active drag retains its mapped, armed surface until `drag-end` before starting expiry.
   The existing fallback window mode keeps its normal GTK teardown. Communication is one JSON
   object per line over stdin/stdout:
   - shell → helper: `{"uri": "<file uri>", "width": w, "height": h}` (logical px) to arm it
     for an item; `{"uri": null}` to disarm.
   - helper → shell: `{"event": "ready"}`, `"enter"`, `"leave"`, `"click", "button": n`
     (press + release under the drag threshold), `"drag-begin"`, `"drag-end"`.
   - Drag content: `Gdk.FileList` for the URI (Files, browsers and documents accept it); drag
     icon: the same preview the current window mode shows (thumbnail or file icon, 96×64,
     radius 12). PNG images (up to 20 MiB) also offer their own bytes as `image/png`, read asynchronously after arming; other image types offer only the file (Rev 58: GJS cannot serve PNG data on request, and decoding during `prepare` or `drag-begin` delays Wayland's start_drag past a quick release). The drag icon uses the thumbnail only if it finished loading (glycin decodes it in its own process, never on the helper's main loop); otherwise the file icon.
     Known limit: a PNG dragged before its bytes finish loading (a few ms after hover) offers only the file for that drag, so a target that accepts nothing but image data refuses it (also on a quick retry, since each arm reloads); a drag a moment later offers both. Glycin's PNG loader ignores the requested scale, so a large PNG's full-size texture stays in the helper while that item is armed (about 32 MiB for a 4K screenshot). Without the Gly/GlyGtk4 typelibs the drag icon is always the file icon.
2. **Lifting.** The shell finds the window (`window-created`, matched by the subprocess PID)
   and parks it until an item is armed. It then moves the `MetaWindowActor` from
   `global.window_group` into a dedicated container just above the Tote menu actor in
   `Main.layoutManager.uiGroup`, and keeps the previously focused window focused
   (the helper must never take keyboard focus or appear in Alt+Tab, the overview or
   any Andromeda window list). It goes back to `global.window_group` before the helper exits,
   on disable, and if the window is unmanaged. No `CRITICAL` or stacking warnings while lifted,
   including when other windows map, raise or close meanwhile.
3. **Hover hands over the press.** While the pointer is over a Tote item (file rows, capture
   thumbnails; not the pin buttons, header or section titles), the helper window is moved and
   sized to that item's transformed rect and armed with its URI, and Tote releases its modal
   grab (keep the menu open; restore the grab as soon as the pointer leaves the items or the
   helper reports `leave`). Item hover visuals are driven from the helper's `enter`/`leave`
   (the item no longer receives Clutter hover while the helper covers it).
4. **Click passthrough.** `click` button 1 runs the item's existing click action (open), button
   3 its context menu, at the item. Pin buttons stay outside the helper's rect.
5. **Drag.** On `drag-begin` Tote closes at once (stock close animation), the helper stays
   lifted and armed until `drag-end`, then it's disarmed and returned below the shell. The drop
   is the target app's business; Tote does nothing on drop.
6. **Without the grab.** While the grab is released, Tote must still close on: a press on any
   shell UI outside Tote (`global.stage` `captured-event`), focus moving to another window
   (`global.display` `notify::focus-window`), the overview opening, and Super. Keyboard: opening
   Tote with the keyboard or pressing a key while it's open keeps/restores the modal grab;
   keyboard navigation is unchanged.
7. **Fallback.** If the helper isn't ready yet, has died, or lifting fails, Tote keeps today's
   behavior exactly (shell-side drag detection → `_dragOut()` → the two-step window).
8. `disable()` and lock: stop the helper, restore the window actor and the modal grab state,
   disconnect everything. Surface helpers exit through stdin EOF after actor restoration;
   fallback helpers keep their existing dismissal. Reduced motion changes nothing here.

## Probe
- Reuse the spike recipe: hide the overview first; warm up each virtual pointer with two
  motions (the first lands at y=0); `tools/probe/drop-target.js` is a GTK window with a
  `Gtk.DropTarget` for `Gdk.FileList` that writes what it receives to a file.
- Open Tote with a pinned fixture file, wait for `ready`, move the pointer over the row: the
  helper rect matches the row, the grab is released, the row shows hover.
- Press, drag to the drop target, release: the target logs the file URI; Tote closed on
  `drag-begin`; afterwards the helper is disarmed and its actor is back in `window_group`.
- Click without moving: the item's open action runs (stub it), no drag.
- Pointer leaves the items: grab restored; a press on the top bar closes Tote.
- Rapid hover/disarm/rearm and Super/overview close cycles keep the same GTK-mapped window;
  its parked actor is neither painted nor picked. Close Tote through overview, then exit the
  helper on EOF while overview still hides the window groups: no GTK unrealize or warning.
- Kill the helper mid-session: the next drag uses the two-step fallback.
- No `CRITICAL`, no "Can't update stage views" added, focus never moved to the helper.
- This needs a real mouse too: after the probe passes, the user tries Files, a browser and a
  chat app on their own session.

## Rev 1 — never expose the drag surface as a blank window (2026-11-11)

Real-session report: dragging a photo sometimes produces a small blank window. The user's
Wayland setup has a 2560×1600 laptop at 1.667 and a docked 3840×2160 monitor at 1.5.
The transparent **surface** helper must never appear as an ordinary window, including its
first map, remaps, monitor/scale changes, drag completion/cancellation, failure and shutdown.
The explicit two-step fallback remains a separate window with a preview, name and hint.

### Audit of the previous paths

| Path | Exposure |
|---|---|
| `ToteDragSurface._windowCreated()` → `_queuePlace()` | Hints were set immediately, but actor discovery, parking and lifting waited for `BEFORE_REDRAW`. The actor could be absent on that pass, leaving its initial opacity 255 in `window_group`; Mutter's initial placement could be painted before the requested item geometry. |
| Stock `WindowManager._mapWindow()` | No handler intercepted the first map or later maps. A utility window skips the normal animation but keeps its initial opacity; if normal-window mapping wins the hints race, its animation and completion explicitly set opacity 255. |
| `_trackActor()` | Cached one actor, remembered its original opacity (usually 255), and only watched mapping/destruction. It did not quarantine a replacement actor, an unexpected parent or an external opacity change. |
| `_place()` | This was the only intentional opacity-1 path: a mapped, armed actor lifted above Stash, including while waiting for GTK resize/configure. Parent/opacity changes after placement had no immediate guard. |
| Remap/unmap, stack sync, focus/raise, monitor/scale changes | Mapping only queued placement; there was no parent guard or explicit monitor/scale invalidation. `_queuePlace()` refused work during a drag, and `drag-begin` canceled pending placement. A displaced/remapped actor could remain outside its lift, at opacity 1 or the native default. Focus handback did not protect painting. |
| `_returnActor(helper)` on disarm/leave/click/menu close/drag-end | Reparented to `window_group` before zeroing opacity and applying the empty clip. Normally one synchronous call, but the ordering allowed callbacks to observe an exposed actor. |
| `_returnActor(helper, true)` on expiry, early menu close, EOF, read/write error, failed lift, replacement/unmanaged window, lock or disable | Explicitly restored the original opacity and clip while the client could still be mapped. Draining commands and asynchronous stdin close/client exit left an ordinary visible surface until Mutter removed it. |
| `Tote._dragOut()` / `tote-drag.js` window mode | Intentionally maps a visible, undecorated **content** window, moves it on `shown`, raises and activates it. This is the existing fallback, not the transparent surface PID; the surface guard must not intercept it. |

The first-map gap and the full-opacity return before asynchronous exit are the strongest
explanations for the report. A docking/scale-related remap or failed handoff could trigger
either. No real-session reproduction identifies a single cause yet.

### Required lifecycle

- Block the stock bound `global.window_manager::map` handler while enabled and forward all
  other PIDs to the saved stock method. For surface PIDs, set opacity 0 and an empty clip
  synchronously, apply utility/skip-taskbar hints, track the actor, and call `completed_map`
  without entering the stock animation. Reparent only in a deferred placement pass. If the
  stock handler cannot be intercepted, do not start a surface helper; use the fallback.
- Guard every discovered actor's opacity, parent, mapping and clip. Opacity 1 is allowed
  only in the dedicated lift while armed (including an active drag). Elsewhere the actor
  stays at opacity 0 with an empty clip. Unexpected opacity/parent changes fail hidden
  immediately, then deferred placement repairs the handoff. Keep guards through client exit;
  disable disconnects them and leaves the actor hidden.
- Park **before** reparenting. Never restore the surface's original full opacity or clip,
  even on failure or shutdown. Track replacement windows/actors and park older actors too.
- Observe monitor layout and Shell scale changes: immediately hide and exclude input,
  restore the modal grab, invalidate the transformed item geometry, and rearm at the new
  rect/sequence. Keep stage/Wayland logical coordinates; do not multiply them by GTK's
  buffer scale. GTK chooses its buffer scale as the surface moves between monitors.
  An active drag can relift its mapped surface after a remap without reopening Stash.
- GTK remains undecorated, nonfocusable, with transparent background and no background
  image, border or shadow. Show without `present()`. Shell applies utility and hidden-from-
  window-list hints on every map; stock Alt+Tab and overview filter `skip_taskbar`, as do
  Andromeda's taskbar/window lists. Preserve the previous client focus on mapping and presses.

### Probe coverage and handoff

`toteDragOut` now uses a PNG fixture and observes every stage `after-paint` from before helper
spawn through repeated opens/arms, completed drags, Escape cancellation/retry, a forced GTK
unrealize/remap, simulated stack displacement/full opacity, scale changes, overview/EOF,
helper death/fallback and disable/client exit. It also samples each helper's WM map completion.
`tote-surface-frames.json` retains every sample, including on a failing run. Assertions require
opacity at most 1 throughout, opacity 0 plus an empty clip outside the armed lift, and hidden
state on every initial/replacement map. Successful drops must contain the photo URI; cancellation
must add no drop. Check real overview previews, Alt+Tab lists, running apps and taskbar buttons
before and after native replacement. The helper's `{"remap":true}` command is solely a probe
fixture; ordinary arm/disarm never unrealizes or hides GTK.

Run separately (Claude runs these outside the Codex sandbox):

```sh
PROBE_MODE=tote-drag-out MONITOR=2560x1600 PROBE_SCALE=1.6666667 tools/probe/runprobe.sh /tmp/tote-laptop
PROBE_MODE=tote-drag-out MONITOR=3840x2160 PROBE_SCALE=1.5 tools/probe/runprobe.sh /tmp/tote-docked
PROBE_MODE=tote-drag-out MONITOR=2560x1600 MONITOR2=3840x2160 tools/probe/runprobe.sh /tmp/tote-two-monitors
```

The scale transition runs while armed and tests a drop at the applied scale and after restoring
it. At the default requested scale 1 it tries 1.5; unsupported advertised modes are logged as
SKIP. `MONITOR2` adds a second virtual output; the fixture translates the actual Stash menu and
moves the drop target onto each output, checks the helper's monitor, and drops there. Existing
`probeScale()` deliberately leaves custom multi-monitor configurations alone; the probe logs
each actual monitor scale, so the two-output run alone does not certify mixed fractional scales.
The real 1.667/1.5 docking setup still needs a mouse test, including first attempt after opening,
cancel/retry, completion/retry, docking and undocking.

Codex validation: `tools/lint.sh`, `python3 tools/check-imports.py`, shell syntax, and isolated
actor lifecycle assertions. No probe or real-session run in the Codex sandbox; no commit.
