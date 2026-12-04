# 63: Drag desks in the strip to reorder and combine them

User request (2026-11-15): "because our virtual desks are no longer dynamic, clicking and dragging the
virtual desk previews should drag the virtual desk instead of the windows, allowing you to move the
desks around (dragging desk 1 past desk 2/3/etc moves its position, putting the virtual desk on top
of 2 and waiting 500ms should prompt a combine, and letting go will combine the desk."

Scope: the overview's desk thumbnail strip (spec 12 Revs 16-22: thumbnails, names, close, New desk,
scroll buttons) on every monitor that has one. The large desk cards aren't draggable. No new
settings key or prefs row: this is part of `desks-enabled`.

## Background
- Desks turns `dynamic-workspaces` off (`features/desks.js`), so stock's drag-a-window-between-
  thumbnails-to-create-a-desk never happens. What stock still does in the strip: each thumbnail's
  window clones are DND sources, so a press-and-drag on a thumbnail picks up the window under the
  pointer. That's what this spec replaces.
- Mutter 51 has `global.workspace_manager.reorder_workspace(workspace, newIndex)`, which emits
  `workspaces-reordered`. `desksOverview.js` already handles that signal (invalidates thumbnails,
  refreshes names and cards); `deskSwitcher.js` (spec 42) does too.
- `combineDesk(index)` moves a desk's windows to its left neighbor (the right one for the first desk)
  and removes it with spec 12 Rev 14's exit motion. Desk names are positional in
  `org.gnome.desktop.wm.preferences workspace-names`, with `Desk N` as the default for an empty entry.

## Behavior

### Starting a drag
- Primary-button press (or touch) on a thumbnail, then motion past the drag threshold (stock DND's:
  `Clutter.Settings` `dnd-drag-threshold`, scaled like stock DND) starts a **desk drag**. A press and
  release without passing the threshold still switches desks, as today.
- Presses on a thumbnail's name pill, close button, the New desk button or the scroll arrows never
  start a drag. They keep their click behavior.
- No drag with one desk, during an inline rename, during a desk exit/add glide (Revs 14/15), or while
  the overview isn't fully shown (`_adjustment.value === 1`, not closing, not searching).
- Window clones inside thumbnails no longer start window drags while desks is enabled. Restore stock
  draggability in `disable()`. Windows dragged **onto** a thumbnail from a card, the dash or the
  taskbar still move to that desk, unchanged.

### While dragging
- **Lift (150 ms).** The dragged thumbnail scales to 1.08 around its center and is drawn above the
  other thumbnails, names and buttons in its strip. Its name pill rides with it. Its close button is
  hidden and the hover close on other thumbnails is suppressed. The current-desk ring fades out
  (100 ms) for the drag and comes back at the active desk's final place once the drag ends.
- **Movement.** The dragged desk follows the pointer horizontally only (vertical is locked to the
  strip). Its center is clamped between the first and last slots' centers. The slot it came from
  stays empty (the gap).
- **Reorder.** Each other thumbnail has a **combine zone**: the middle half of its width (25 % to
  75 %). When the dragged desk's center passes the zone's far edge (the edge away from the gap), that
  thumbnail and its name slide into the gap (250 ms) and the gap moves to its old slot. Moving back
  reverses this the same way. This only moves the thumbnails visually (translation). Nothing is
  committed to Mutter until the drop.
- **Combine prompt.** If the dragged desk's center stays inside one thumbnail's combine zone for
  **500 ms**, that desk becomes the combine target (150 ms in):
  - the target's thumbnail gets a 3 px `primary` ring (new class
    `andromeda-desks-thumbnail-combine`, radius as the current-desk ring) and scales to 1.05;
  - the target's name pill turns `primary` with `onPrimary` text and reads **Combine**
    (accessible name `Combine with <target name>`);
  - the dragged desk goes to 0.6 opacity, and its name pill is hidden (it would sit over the target's
    **Combine** pill) until the prompt is canceled.

  Leaving the zone, or crossing its far edge (which reorders), cancels the prompt (150 ms out) and
  restarts the 500 ms count the next time the center enters a zone. The 500 ms is one
  `GLib.timeout_add` started on zone entry and removed on exit, drop, cancel and disable. Nothing ticks
  while the pointer isn't in a zone.
- **Overflow (spec 12 Rev 21).** When desks are hidden past an end of the scrolled strip and the
  dragged desk touches that end of the viewport, the strip scrolls one desk at a time (Rev 21's
  200 ms ease, one step per 300 ms while it stays there) and the gap logic continues. The repeat stops
  as soon as the desk moves off the end.

### Dropping
- **On a combine prompt: combine.** The dragged desk shrinks to 0.75 and fades into the target
  (160 ms, Rev 14's exit). Its windows move to the target desk, keeping their stacking order, and it is
  removed. Windows on all desks are unaffected. If the dragged desk was the active one, the target
  becomes active. The remaining thumbnails and cards close the gap with Rev 14's 350 ms FLIP glide.
  The target keeps its place. Its name follows "Combined desk's name" below. Nothing is closed.
- **Anywhere else: move.** The dragged desk eases from where it is into the gap (200 ms, back to
  scale 1). If the gap isn't its original slot, the desk is then moved there with
  `reorder_workspace`. The same desk stays active (its index may change; no desk switch, no switch
  animation). Thumbnails and names don't jump when stock relays them out (FLIP, as Rev 14): each starts
  where it was drawn and glides to 0. The cards reorder behind with Rev 14's card formula over 350 ms,
  and the active card stays centered.
- **Cancel:** Escape, a second button, the overview starting to hide, the desk count changing (a
  desk added or removed elsewhere), a desk switch, a monitor change or `disable()`. Everything eases
  back to where it started (200 ms), or snaps back at once when the overview is hiding or on disable.
  Nothing is committed.

### Names travel with their desks (user-approved 2026-11-15)
A renamed desk (e.g. "School") always keeps its name and carries it to its new place. Desks with a
default name carry their current `Desk N` too. Before a reorder or a drag combine commits, fill
`workspace-names` up to the desk count with each desk's shown name: an empty entry becomes its
`Desk N`, and a custom entry is kept exactly as it is. The labels then move with the desks:
dragging "Desk 1" past "Desk 2" reads "Desk 2, Desk 1", and combining Desk 1 into Desk 2 leaves
"Desk 2". Then move or remove the entry with the desk in the same write as today's
`_removeWorkspace`. (ChromeOS renumbers default names by position. Here the label is how you tell
which desk moved, so it travels.)

**Combined desk's name (user decision 2026-11-15): a custom name wins.** A name is *custom* when its
entry is non-empty and isn't a default `Desk <number>` (default names that were filled in by an
earlier move still count as default). On a combine, the surviving desk takes:
- the target's name if it is custom (both custom: the target's wins);
- otherwise the combined-away desk's name if that one is custom ("School" dropped onto an
  unnamed Desk 2 gives "School");
- otherwise the target's shown `Desk N`.

The same rule applies to the chip menu's "Combine with …", which also goes through `combineDesk`.

### Keyboard
With a desk's name pill focused, **Ctrl+Left / Ctrl+Right** moves that desk one place (mirrored in
RTL), with the drop's commit motion. Focus stays on the moved desk's name. No-op at the ends. The chip
menu's "Combine with …" stays the keyboard path for combining.

### Motion
Every ease uses the overview's cubic-bezier(0.2, 0, 0, 1). With animations off or reduced motion,
every step is instant and the 500 ms combine hold still applies.

## Implementation notes
- `features/desks.js`:
  - `reorderDesk(fromIndex, toIndex)`: validates the indices like `combineDesk`, fills and reorders
    names, then calls `reorder_workspace`. It takes an optional FLIP capture from the overview, like
    `_removeWorkspace` does with `captureRemoval()`.
  - `combineDesk(index, targetIndex = neighbor)`: generalize the target (default unchanged for the
    chip menu). Activate the target when the combined desk was active.
- `features/desksOverview.js`: the drag lives on each `ThumbnailsBox` the feature already patches.
  - Use a Clutter gesture on the box (GNOME 51's gesture API, as the box's stock `ClickGesture`), or
    a press/motion pair with a `global.stage.grab` for the drag's lifetime. Not DND: the cards, dash
    and window drop targets must never see a desk drag. If you need an event filter, pass `null` as the
    stage (AGENTS.md). The stock click-to-switch must not fire after a drag.
  - Thumbnails are moved with `translation_x` only (additive, never written by stock; the names and
    closes already bind to it). The lift scale uses the thumbnail's pivot point, reset after the drag.
    No `set_size`, restyling or relayout per motion event. Read slot geometry from the stored
    allocations once at drag start (`allocation.x1`, never `get_allocation_box()`, AGENTS.md).
  - The combine target style is a pseudo-class or style class toggled once on entry and exit, never
    per frame.
  - Clean everything up in `disable()` and on box destroy: grab, timeout, translations, scales,
    opacity, style classes, and the stock clone draggability.
- Stock touches: the thumbnail WindowClone's draggable and the box's click path. Patch through the
  existing `_patch`/InjectionManager, with fallback to the original when the feature is off (stock
  binds methods at construction).

## Testing
Probe steps (`tools/probe/probe-ext/extension.js`, desks section), driven with the virtual pointer.
Mind the hot corner at (0, 0), see the probe notes.
1. 3 desks named A, B, C, a window on each. Drag A past B: the order is B, A, C; the windows stayed
   with their desks; the active desk is unchanged; the names read B, A, C; no switch happened.
2. Drag C onto A and hold 600 ms: A has the `andromeda-desks-thumbnail-combine` class and its pill
   reads Combine. Release: 2 desks; A holds C's window; C's name is gone.
3. Hold over a desk for 300 ms, then move off and drop in the gap: no combine, order unchanged.
4. Escape mid-drag: order, names and translations are unchanged; the thumbnail scale is 1.
5. A press and release on a thumbnail still switches desks. A press and drag on a window inside a
   thumbnail drags the desk, not the window. A window dragged from a card onto a thumbnail still
   moves.
6. Ctrl+Right on a focused name moves the desk one place.
7. No `JS ERROR`/`CRITICAL`, no "Can't update stage views", no timeout left after the drag (count
   GLib sources before and after if the probe can).

Nested check (scale 1.667, dark and light): the lift, the gap slides, the combine prompt, drop and
cancel motion; 2, 4 and 16 desks (scrolling strip); a secondary monitor's strip; the active desk
dragged and combined.

## *Rev 1* No hold-to-combine; desks dodge sooner; a merge button on each preview (user request 2026-11-16)
User: "lets remove the combine feature where we drag and hold over a virtual desk preview to
combine. The virtual desks needs to dodge easier, it feels a little janky. A merge button should
show next to the close button on the virtual desk preview to merge adjacent desks, just like on
ChromeOS."

This replaces the **Combine prompt** and **Dropping → On a combine prompt** parts above. Reorder,
cancel, names travel, the keyboard path and the overflow scroll stay.

### Drag: no combine
- Remove the combine zone, the 500 ms hold timer, the target's ring and 1.05 scale, the
  **Combine** pill and its accessible name, the dragged desk's 0.6 opacity and hidden pill, and
  the drop-to-combine path. Delete the `andromeda-desks-thumbnail-combine` ring actor and the
  `andromeda-desks-name-combine` style along with their CSS. A drop anywhere is a move.
- **Dodge at the center (ChromeOS `DesksBarView::DetermineMoveIndex`).** A neighbor slides into the
  gap as soon as the dragged desk's center crosses the neighbor's slot center (was its far
  quarter-edge, 75 % of the way). Moving back past the gap's new neighbor's center reverses it, the
  same rule each way, so there's no dead zone and no flip-flop at a boundary.
- **Slides retarget, never restart.** A neighbor's slide is 200 ms (was 250) with the overview
  curve. A slide that's interrupted continues from the neighbor's current translation toward the
  new target. It never snaps or restarts from the slot. A neighbor whose target hasn't changed isn't eased again.
- **No lag on the lifted desk.** It follows the pointer on every motion event with a direct
  `translation_x` (no ease, no per-event allocation). Precompute the slot bounds and clamp limits at drag start, not with
  `Math.min(...map)` per event.
- Find and fix any other jank in the drag: stutter while the lift ease runs, the ring fading, the
  names riding with their thumbnails a frame late, or a jump at drop. Test it at
  1.667 with 4 and 16 desks.

### Merge button (ChromeOS `DeskActionView` combine button)
- A second hover button per strip thumbnail, `St.Button` class `andromeda-desks-thumbnail-merge`,
  the close's look (20 px circle, `primary` with `onPrimary` glyph, Rev 19 fallback colors), 12 px
  icon `icons/desk-merge-symbolic.svg` (new, our own drawing: two short arrows meeting at a center
  bar, 16x16 viewBox, single path, `fill="#000"` like the other symbolic icons). Created, kept in the
  name data (`merge`), its `translation-x` bound to the thumbnail, and destroyed together with the close.
- **Place:** in the thumbnail's top-right corner beside the close: the close keeps its spot
  (4 inside), the merge sits 4 px before it (mirrored in RTL). Both buttons are hit-tested as reactive
  children, so neither one switches desks (`_activateThumbnailAtPoint`) or starts a desk drag.
- **Shown** with the close (same fade, 300 ms in / 133 ms out) on the hovered thumbnail, while more than
  one desk exists **and the desk has windows** (as ChromeOS: with no windows, merging and closing
  the desk do the same thing). Hidden during a desk drag, rename and desk exit/add glides, like the close.
- **Tooltip and accessible name:** `Combine with <neighbor name>`, through the strip's existing
  tooltip (`_showTooltip`). The neighbor is the left one, or the right one for the first desk
  (mirrored in RTL, matching what the user sees as adjacent). The close's tooltip becomes
  `Close desk and windows`.
- **Click:** `combineDesk(index)` with the default neighbor: the windows move to it keeping their
  stacking, the desk leaves with Rev 14's exit and the others close the gap. If the merged desk
  was active, the neighbor becomes active. No overview exit. The name follows "Combined desk's
  name" above: a custom name wins, so merging "School" into an unnamed Desk 1 leaves "School".
- The chip menu's **Combine with …** and the card's close are unchanged.

### Testing (replaces steps 2 and 3)
2. Hover desk C (with a window, 3 desks A, B, C): the close and the merge buttons both show, the
   merge to the left of the close. The tooltip reads "Combine with B". Click merge: 2 desks; B
   holds C's window; no desk switch unless C was active (then B becomes active).
3. An empty desk shows the close only. One desk: neither button shows.
3b. Drag A slowly right: B slides into the gap as soon as A's center passes B's center, and back
   again when it returns. Holding still over B for 1 s does nothing (no ring, no Combine
   pill, no timer: count GLib sources). Dropping over B's center is a move.

## Rev 2 (2026-12-03)

Default names are positional again. Unnamed desks renumber as `Desktop N` after reorder or combine.
Custom names still travel with their desks and take precedence when combined. See [spec 108](108-taskbar-desk-pill.md#part-1-names-codex).
