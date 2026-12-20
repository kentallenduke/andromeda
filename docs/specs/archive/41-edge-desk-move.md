# 41. Hold a dragged window at the edge to move it to the next desk

**Reverted 2026-11-13 at the user's request.** The code, the `edge-desk-move-enabled` key, the
tests and the probe mode are gone; edge drags half-tile as before. Kept for history only.

User request (2026-11-12): "if you drag the window all the way to the left or right, there
should be a 500ms delay, with an animated spinning wheel around the cursor. Once it finishes,
a tooltip should show up that says 'move to [name of virtual desk].' If there is no desk to the
left or right, the tooltip should say 'no desks to the left.'"

User choices (2026-11-12): on release **the window moves and you follow it**; the hold **turns
the half-tile preview into the move** (let go early = half tile, as today).

## Trigger

- Only a pointer- or touch-driven window **move** grab (`Meta.GrabOp.MOVING`, not keyboard
  moves), of a normal window that is not on all desks.
- The pointer is in mutter's **side edge-tiling band** of the left or right edge of the whole
  layout (the zone where the stock half-tile preview shows; no neighboring monitor on that
  side), and **not** in spec 21's quarter-tiling corner zones. Reuse `features/windowTiling.js`'
  zone math and its pointer tracking; it already sees every grab.
- Entering the band starts the hold. The stock half-tile preview shows as today while the
  ring runs.

## Ring (500 ms)

- A circular progress ring centered on the pointer: 32 px diameter, 3 px stroke, round caps.
  Track: `onSurface` at 20 % alpha; arc: dynamic `primary`. The arc grows clockwise from 12
  o'clock to a full circle over **500 ms** (linear), while the whole ring rotates at one turn
  per second, so it reads as a spinning wheel. It follows the pointer.
- Fades in over 100 ms (standard decel, `lib/motion.js`) when the hold starts.
- Leaving the band before 500 ms cancels: the ring fades out (100 ms) and nothing else changes.
- Reduced motion / animations off: no rotation, the arc still fills (it is the timer), no fades.
- Draw it cheaply: a ≤ 40 px actor, repainted per frame at most (a small Cairo DrawingArea or a
  shader are both fine at this size); it lives in `Main.layoutManager.uiGroup` above windows,
  non-reactive.

## Tooltip (after 500 ms)

- The ring disappears and the stock half-tile preview is hidden (and kept hidden while the
  tooltip shows).
- A tooltip appears beside the pointer, on the side toward the screen center (12 px gap,
  vertically centered on the pointer), styled like the taskbar's app-name label (same font,
  fill, radius, padding, ink); fades in 100 ms.
- Text: **"Move to {desk name}"** where the desk is the adjacent one in that direction
  (`Desks.getName(index)`, "Desk N" fallback); with no desk that way: **"No desks to the
  left"** / **"No desks to the right"**. Direction is visual, so in RTL left still means the
  desk shown to the left in the desk strip.
- Leaving the band hides the tooltip (100 ms) and restores stock behavior; coming back starts
  a fresh 500 ms hold.

## Release

- **With a desk to move to:** the window does not tile. It moves to that desk and the view
  switches with it, the way stock `Main.wm.actionMoveWindow(window, workspace)` does (the
  window stays on screen while the desks slide; use our desk switch animation). On the new
  desk the window gets back the frame rect it had **when the drag started** (size and position;
  if it was maximized or tiled then, restore that state). Mutter may already have applied its
  edge tile at grab end: undo it the way `windowTiling.js` already handles mutter's late edge
  effect, so exactly one move/animation runs.
- **"No desks …":** the window is dropped untiled where it was released (no half tile, since the
  preview was replaced by the tooltip), clamped so its title bar stays reachable.
- Released before 500 ms: stock half tile, unchanged.
- The grab ending any other way (Esc cancels the move, window unmanaged, overview opening,
  monitors changing) cancels the hold silently.

## Setting

New key `edge-desk-move-enabled` (boolean, default `true`, summary "Move windows to the next
desk by holding them at the screen edge"), **no preferences row**: add it to the "Simpler
preferences" list in `docs/specs/README.md`. Works whether or not quarter tiling is on.
User session mode only.

## enable()/disable()

Everything created is destroyed, every signal and timeline/later removed, and a hold in
progress canceled (ring and tooltip destroyed, stock preview allowed again).

## Tests

Unit-test the pure parts: band/zone decision (left/right band hits, corner zones and top edge
miss), target desk index and tooltip text for first/middle/last desk and RTL, release decision
(hold < 500 ms → tile, ≥ 500 ms with target → move, without → plain drop). Probe step
`edge-desk-move` (no probe runs while prototyping, user rule — nested demo only): with three
desks, drag a window to the right edge with the virtual pointer, hold 600 ms, check the tooltip
text, release, check the window is on desk 2, desk 2 is active, and its frame equals the
pre-drag frame; repeat at the right edge of the last desk and check "No desks to the right" and
that the window stayed and is not tiled; and a 200 ms hold still half-tiles.
