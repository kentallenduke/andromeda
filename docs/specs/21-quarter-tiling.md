# 21 Quarter tiling by dragging (user request 2026-11-03)

No board. Dragging a window by its title bar into a **screen corner** tiles it to that
quarter of the work area, the way dragging to a left/right edge already tiles it to a half
(stock mutter edge tiling, which stays as is). Replaces the quarter buttons of the removed
window layout menu (spec 11, removed the same day).

Files: new `features/windowTiling.js`, `extension.js` (register `window-tiling`, modes
`['user']`), schema key + prefs row, `stylesheet.css` if the preview needs a class, probe.

## Reuse before spec 11 is deleted
`features/windowLayoutMenu.js` already has what this needs: `_tileRect(area, side)` (quarter
geometry, right/bottom take the odd pixel), the floating-rect restore state, and the 300 ms
resize animation (`_prepareResize` / clone cross-fade / `_finishResize`, bezier 0.2,0,0,1,
`adjustAnimationTime`). Move what's needed into `lib/windowResize.js` (or into the new
feature) **without importing from windowLayoutMenu.js**, because that file is deleted next.

## Setting
`window-tiling-quarters` (b, default true): prefs row "Quarter tiling" (subtitle "Drag a
window into a screen corner to fill a quarter of the screen"), next to the taskbar rows.

## Zones (logical px, pointer's monitor; work area = `getWorkAreaForMonitor`)
Only during a pointer move grab (`grab-op-begin` with `Meta.GrabOp.MOVING`; not keyboard
moves, not resizes) of a normal, resizable window that `allows_resize()`.
- Track the pointer while grabbed: stage motion isn't delivered over clients on Wayland, so
  use the cursor tracker's `position-invalidated` + a `BEFORE_REDRAW` later reading
  `global.get_pointer()` (as `features/magicPointer.js` does). Stop on `grab-op-end`.
- **Corner zone**: pointer within **8 px of a monitor side** (left/right, where mutter's own
  edge tiling triggers) **and** within **max(96 px, 1/6 of the monitor height)** of its top
  or bottom; or within 8 px of the **top** edge and within **max(96 px, 1/6 of the monitor
  width)** of the left/right edge. Measured against the monitor rect (the edges you can
  push the pointer against), not the work area.
- Anywhere else: stock behavior untouched (half tiling, top-edge maximize, plain move).

## Preview
While in a corner zone show a quarter preview using the stock tile preview look: reuse
`Main.wm._tilePreview` (`TilePreview.open(window, rect, monitorIndex)` / `close()`) if its
API fits, otherwise an actor with the stock `tile-preview` style class in
`global.window_group` above the window. Mutter may ask for its half/maximize preview at the
same time (`show-tile-preview` / `hide-tile-preview` on `global.window_manager`): while a
quarter zone is active, our quarter rect wins (patch `Main.wm._showTilePreview` with an
override that falls back to the original once the feature is off or no quarter is active).
Leaving the zone hides our preview and lets mutter's own preview come back.

## Drop
On `grab-op-end` with a quarter zone active: remember the window's floating frame rect
(from before the drag began, or the restore rect if it was already tiled), let mutter finish
its grab, then in a `Meta.LaterType.BEFORE_REDRAW` later: untile/unmaximize if mutter tiled
or maximized it, and `move_resize_frame(true, quarter)` with the 300 ms resize animation.
Use the shared helper for the quarter rect (no gaps; right/bottom take the odd pixel).

## Dragging a quarter-tiled window out
Like stock half tiling: when a move grab starts on a window this feature tiled and its
frame still equals the quarter rect, restore the remembered floating **size** as soon as the
pointer moves more than 8 px, keeping the pointer at the same relative x along the title
bar (clamped so the title bar stays under the pointer). Forget the quarter when the window
is resized by the user, maximized, fullscreened, moved to another monitor, or destroyed.
A work-area change doesn't forget it: the window moves to its new quarter (spec 12 Rev 77).
When a drag ends in a stock half tile or maximize, a later drag-out or unmaximize restores
the floating size even if Mutter saved the quarter as its restore rect.

Escape during a drag-out restores the half (ours or stock) or quarter and its floating size (Rev
2026-12-13). A maximized window stays on the monitor it reached, as in stock GNOME, and keeps its
floating size, moved inside that work area. For halves and quarters, two late updates can look like
a new state, so they are ignored for at most 1 s:
- the window is back in place, but Mutter still reports the monitor it was dragged to;
- the client commits the drag's size after the grab has ended.
Any other frame or mode, a new grab or a new tile ends the wait at once. If the window still
doesn't match its tile when the second is over, it becomes a floating window.

Unmaximizing a quarter or Andromeda half returns it to its floating position and size when it
was maximized outside a drag. This applies to the keyboard, the window's own maximize button,
a title-bar double-click, and the window menu. If the floating frame's center is outside the
monitor where the window was maximized, unmaximizing moves the frame into that monitor's
current work area as far as its size allows. Untiling a stock GNOME half entered from a
remembered tile outside a drag also restores the floating frame. The restored window moves
clear of bars that now cover an edge that was inside the work area before (Rev 2026-12-13).

## enable()/disable()
Everything per AGENTS.md: disconnect display/cursor signals, remove laters, close the
preview, restore patched methods (overrides fall back to the original once off), stop any
running resize animation leaving windows at their final rect.

## Probe (`PROBE_MODE=window-tiling`, also in the full run)
- Zone math as a pure function: each corner hits at the 8 px edge band and the 96 px / 1/6
  limits, misses just outside; middle of side edges and top-centre return null.
- Quarter rects on an odd-sized work area cover it exactly with no overlap.
- A real drag of a GTK4 fixture window (`window.begin_grab_op(Meta.GrabOp.MOVING, ...)` with
  a virtual pointer, or the probe's existing drag helpers) into each corner ends at that
  quarter's frame rect; preview visible during the hover, gone after; dragging it out
  restores the original size. A drag to the middle of the left edge still half-tiles (stock).
- Quarter → stock half tile → drag-out and quarter → Super+Up maximize → unmaximize or
  drag-out restore the original floating size. Quarter → `window.maximize()` →
  `window.unmaximize()` restores the original floating frame within 2 px.
- Disable mid-drag leaves no preview, laters or patched methods. Wait for the native grab
  to end before re-enabling; a new drag still tiles, including a floating window already
  the size of a quarter. A missing resize timeline reports a failure without throwing.
- Shot `window-tiling-preview.png` with the preview showing in the top-left corner.

## *Rev 2* Quarter tiles animate like GNOME's half tiles (user report 2026-11-05)

On the user's machine a corner drop does not visibly animate, while stock half tiling does.
Mutter 51 has no quarter tiling API (only maximize/tile left/right), so keep our quarter
geometry but **play GNOME's own size-change animation** for it:
- Drive the stock path in `ui/windowManager.js`: `Main.wm._prepareAnimationInfo(shellwm,
  actor, oldFrameRect, Meta.SizeChange.MAXIMIZE)` before `move_resize_frame`, then
  `Main.wm._sizeChangedWindow(shellwm, actor)` once the frame has the quarter rect (same
  trigger stock uses: shellwm `size-changed`, or our BEFORE_REDRAW check). Stock finishes
  through `_sizeChangeWindowDone` → `shellwm.completed_size_change(actor)`; mutter never
  started a size change for these, so that call would log "Error in size change accounting":
  while the feature is enabled, override `Main.wm._shellwm.completed_size_change` on the
  instance to swallow the call **only** for actors we started (a Set), falling back to the
  original for everything else and once disabled.
- One animation per drop, from the rect the user dropped the window at to the quarter: at a
  side edge mutter may half-tile/maximize the window first (its own size-change animation).
  Take the source rect from that animation's `actor.__animationInfo.oldRect` (or the frame
  before the grab ended), stop it cleanly (`_sizeChangeWindowDone`), and run ours; no double
  animation, no jump. Same for drag-out (floating size restore): stock-style animation only if
  stock half tiling animates its drag-out (it doesn't; keep it instant).
- Delete `WindowResize`'s clone/timeline code if nothing else uses it (check
  `git grep WindowResize`); keep the rect helpers and tile state in lib/windowResize.js.
- Reduced motion / animations off: stock behavior (no animation). disable() mid-animation
  leaves the window at its final rect, scale 1, translation 0, no clone, override removed.
- Probe: drop into each corner with animations on: a clone exists during the animation, the
  actor's scale moves from <1 toward 1 over ~250 ms (WINDOW_ANIMATION_TIME), ends at the
  quarter with scale 1; no "size change accounting" warning in the shell log; a drop at the
  left edge's corner zone (where mutter also half-tiles) runs exactly one animation.

## *Rev 3* Keyboard quarters (user request 2026-12-06)

User: "write the spec for keyboard quarters." Quarters had no keyboard path (only corner drag, the
layout picker and the window menu). Add one in the Windows way, with **no new shortcuts**: the
existing Super+arrow actions step a window through halves and quarters. Keyboard and automatic
tiling of whole layouts stays declined (2026-11-06); this Rev covers only these four keys.

Files: `features/windowTiling.js`, a pure step table in `lib/windowResize.js` (or a new
`lib/tileSteps.js` if that file has no pure helpers), `tools/window-tiling-test.js`, the
`window-tiling` probe in `tools/probe/probe-ext/`, `tools/probe/coverage.json`. No schema, prefs,
CSS or window-menu change.

### When it applies
Only while `handlesHalfTiles && quartersEnabled` (both on by default; the divider key has no prefs
row). Otherwise every key behaves exactly as today. Normal action mode only: the overview's
Super+Left/Right handling (`handleOverviewTileBinding`) is unchanged, and Super+Up/Down do nothing
new in the overview.

### Bindings
Mutter action names, so a user who remapped them keeps their keys: `toggle-tiled-left`
(Super+Left), `toggle-tiled-right` (Super+Right), `maximize` (Super+Up, **new** custom handler),
`unmaximize` (Super+Down). Add `'maximize'` to `TILE_BINDINGS` with the same install/restore path
(`_bindingModes`, `Meta.keybindings_set_custom_handler(name, null)` on restore). Its handler must
reproduce the stock action for every window this Rev doesn't step: `if (window.can_maximize())
window.maximize()` (mutter `handle_maximize`). Key auto-repeat is ignored for all four (a held key
steps once).

### Step table
"Current" is the window's tile: the in-flight target (`state.tile.side`) while a tile move is still
animating (so quick presses chain from the target, not the mid-animation frame), else
`getTile(window)`. A stock vertically maximized half counts as that half (`getTile` already does).

| Current | Super+Left | Super+Right | Super+Up | Super+Down |
|---|---|---|---|---|
| floating, maximized, `top`/`bottom` half | today | today | stock maximize | today |
| left half | today (restores floating) | today (right half) | **top-left** | **bottom-left** |
| right half | today (left half) | today (restores floating) | **top-right** | **bottom-right** |
| top-left | **left half** | **top-right** | **maximize** | **left half** |
| top-right | **top-left** | **right half** | **maximize** | **right half** |
| bottom-left | **left half** | **bottom-right** | **left half** | floating (today) |
| bottom-right | **bottom-left** | **right half** | **right half** | floating (today) |

"today" = the current handler unchanged (including snap assist from a floating window). Bold
cells are new. The vertical keys are a ladder per column: maximize ← top quarter ← half → bottom
quarter → floating. A sideways key at a quarter's outer edge widens it to that half.

Behavior change to note in the commit: **Super+Down on a half now goes to the bottom quarter**
instead of restoring the floating frame. From a half, floating is still the same-side key
(Super+Left on a left half) or Super+Down twice.

### How each new step moves the window
- To a quarter: `tileQuarter(window, corner)` on the window's current monitor, standard quarter rect
  (no `split`), same animation as a corner drop (Rev 2).
- Quarter → half: `tile(window, side)` directly, **never** `tileFromUser`: snap assist opens only
  when a floating or maximized window is first tiled, not while stepping.
- Top quarter → maximize: `window.maximize()`. The existing restore keeps working: Super+Down on
  that maximized window returns the pre-tile floating frame (`stockRestore`), as the Rev 1 probe
  line "quarter → Super+Up maximize → unmaximize" already requires.
- The floating frame saved when the window first left floating is kept through every step
  (`tile`/`tileQuarter` already read `state.tile.floating`); a quarter → floating step after any
  number of steps restores that frame, not an intermediate tile.
- A half that leaves a divider pair for a quarter breaks the pair: the divider hides through the
  existing `_queueDividers`, the other half stays where it is. A quarter → half step pairs with
  an opposite half through the existing `_tileGeometry` logic (shared split ratio included).
- Windows that `canTileQuarter` rejects (not resizable, fullscreen, hidden player) get today's
  behavior for every key, and stock maximize for Super+Up.

### Tests
- `tools/window-tiling-test.js`: the step table as a pure function `(current, key) → target | null`
  (null = today's behavior), every row and column above, plus unknown input → null.
- Probe (`PROBE_MODE=window-tiling`), GTK4 fixture window at `PROBE_SCALE=1`, `1.6666667` and `2`
  (`MONITOR=2560x1600`):
  - From floating: Super+Left → Super+Up → Super+Right → Super+Down → Super+Down ends floating at
    the original frame, passing left, top-left, top-right, right, floating; each tile frame equals
    the quarter/half rect within 1 px with whole-px x/y/width/height.
  - Top-left → Super+Up maximizes; Super+Down then restores the original floating frame.
  - Divider pair (left + right halves): Super+Up on the left one → top-left quarter, divider gone,
    right window unchanged; Super+Down → left half, divider back.
  - Two presses 50 ms apart (Super+Up, Super+Up from a left half) end maximized (chaining from the
    in-flight target).
  - Super+Up on a floating window maximizes (stock fallback); with `window-tiling-quarters` off,
    Super+Down on a left half restores floating as before.
  - One real virtual-keyboard Super+Up press (not just the handler call) proves the binding is
    installed; disable() restores the default `maximize` handler (Super+Up after re-enable with
    the feature off maximizes via stock).
  - No JS ERROR or CRITICAL in the log.

### Known limit (2026-12-16, v47 sweep)
Minimizing runs a queued taskbar rebuild at once (spec 38). If a window is minimized and the taskbar is moved within the same frame, a quarter on
another desk can keep its old frame until the next work area change. Only a script can do both in one frame; with the windows already hidden, every quarter follows.
