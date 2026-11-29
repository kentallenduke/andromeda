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
Keep the floating size through a later stock half tile or maximize; dragging it out or
unmaximizing restores that size even if Mutter saved the quarter as its restore rect.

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
  drag-out restore the original floating size.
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
