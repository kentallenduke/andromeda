# 88 — Top bar arrivals

User request (2026-11-28): "when new top bar icons get put into place, they should animate in
just like how an item gets put into stash. The top bar items should also move smoothly in place
to accommodate for the new top bar icon, similar to how the Swoop share chip works. Use Focus
mode as your test since it gets positioned in front of the notification bell."

## Today

A right-side top bar item that appears (Focus starting a session, the media chip when a player
starts, Stash's button, a screen-recording indicator) snaps into place in one frame. Every item
between it and the clock side jumps over by its width. Only the Swoop Share chips (spec 59/60)
open their slot smoothly (`easeChipWidth` in `features/quickSharePanelBase.js`), and only Stash's
tray previews drop in (`ToteFeature._bounce`, from Chromium's
`ash/system/holding_space/holding_space_tray_icon_preview.cc`).

## Behavior

1. **Which items.** Any child of the primary top bar's right box (`Main.panel._rightBox`) that
   joins the bar while it is on screen: it is added already visible, or a hidden one becomes
   visible. That includes stock indicators and other extensions' buttons, not only Andromeda's.
   Excluded: the overflow dots (spec 55), items that run their own arrival (the Swoop Share
   chips), and items that land hidden in overflow (they show in the dots' popup instead).
2. **The slot opens** like the Swoop Share chip: the new item's slot, plus the box spacing next
   to it, grows from 0 to its natural width over **250 ms** on the STANDARD curve
   (`[0.2, 0, 0, 1]`). Items between it and the clock side slide over to make room. Items on the
   screen-edge side (Quick Settings, and in the Focus case the notification bell) don't move.
   The new item keeps its full natural size the whole time (nothing inside it squeezes); it sits
   centered in the opening slot.
3. **The item drops in** like a Stash preview, with Stash's timing: **150 ms** after the slot
   starts opening, it falls from one bar height above its place (just off the top of the bar)
   to **6 dp** below it over **250 ms** (`[1, 0, 0.8, 1]`), then rebounds to its place over
   **250 ms** (`[0.2, 0, 0, 1]`). About 650 ms in all. It stays fully opaque. While it is above
   its place it is clipped to the top bar, so it never paints on a monitor above the primary one.
4. **Several at once.** Items that join in the same frame each animate. Like Stash's previews,
   each later one (counting from the screen edge toward the clock) starts 50 ms after the one
   before it.
5. **Durations** go through `motionTime()` and the Shell slowdown factor
   (`adjustAnimationTime`), like Stash, so Appearance > Animations scales them.
6. **No animation; the item just appears**, as today, when:
   - animations are off (`enable-animations`, Power Saver) or reduced motion is set;
   - the bar isn't on screen or is moving: the conditions of `canAnimateChip()` (locked, top bar
     unmapped, slid or faded by the fullscreen bar slide);
   - Andromeda is starting: items present when the shell finishes starting up and when Andromeda's
     features finish enabling at login. Items that show up later (a tray icon, a media player
     found a few seconds after login) do animate;
   - a session mode change (unlock, leaving the lock screen) brings items back: anything that
     becomes visible in the same main-loop turn as a `Main.sessionMode` `updated` snaps.
7. **Interruptions.** If an arriving item hides, or leaves the bar, its arrival stops and its
   translation and slot are reset. If it shows again, it arrives again from the start (a hide and
   show within the same frame never interrupted it, so the arrival carries on). If its
   natural width changes mid-arrival (a media title), the slot keeps opening toward the new
   width. A monitor, scale or text-direction change, the panel becoming unanimatable (the
   conditions in 6), or disable() finishes every arrival at once in its final place. Opening Stash or
   its button's menu finishes every leave, and the arrivals of its button and of the items on the screen-edge side (of
   every item if Stash is in overflow once the leaves are gone), so the popup opens in its final place (2026-12-13).
8. **Leaving** (replaced by Rev 1) is unchanged: an item that hides disappears in one frame, and the items beside it
   close the gap at once. The Swoop Share chips keep their own fade and close.
9. **RTL** mirrors it: slots open toward the left box's side (the right in RTL), items on the
   screen-edge side stay put.
10. **Scope.** The primary top bar in the user session, the same scope as spec 55. The lock
    screen, GDM and the secondary top bars (spec 84) are unchanged.

## Implementation notes

- The slot opens inside `PanelOverflowLayout.vfunc_allocate` (`features/panelOverflow.js`), the
  layout that already places every right-box child. Arrivals are part of `PanelOverflowFeature`
  (`panel-overflow-enabled`, on by default with no preferences row). With that key off there's
  no arrival animation. No new key.
- Each arriving child has a progress value `p` from 0 to 1. The layout advances its edge by
  `round(p * (width + spacing))` for that child instead of `width + spacing`, and allocates the
  child at its full natural width centered in that partial slot (whole px). The hidden-set
  decision (`panelOverflow()`) still uses full natural widths, so an arrival never makes items
  flicker in and out of overflow. `vfunc_get_preferred_width` keeps reporting natural widths.
- A `Clutter.Timeline` drives `p`: on `new-frame` it stores `p` and calls
  `queue_relayout()` on the right box. Never start, stop or change an arrival from inside
  allocation or `notify::width`. Detecting arrivals (`child-added`, `child-removed`,
  `notify::visible` on each child container) only marks candidates and queues one
  `Meta.later_add(BEFORE_REDRAW)`. That later checks the conditions in Behavior 6 and starts the
  arrivals; it drops the batch when a session mode `updated` happened since the later was
  queued.
- The drop is `translation_y` on the item's container (the `St.Bin` that is the right-box
  child), scaled by `scale_factor` (6 dp). The start is minus the right box's allocated height,
  read from `allocation`. Move Stash's cubic-bezier timeline helper (`ToteFeature._animate`) to
  a shared lib function and use it from both places, keeping Stash's behavior identical.
- Clip: while any drop is running, `Main.panel._rightBox` gets a clip that is unbounded
  horizontally (the overflow layout places items outside the right box's own box) and spans the
  box's height vertically. Remove it when the last drop ends, on interruption and on disable.
  Leave any clip someone else set alone.
- Excluded items mark themselves with a container flag the arrivals check (for example
  `container._andromedaOwnArrival = true`, set by `QuickShareChip` users before
  `addToStatusArea`). The overflow dots are excluded by identity.
- A pure helper in `lib/panelArrival.js`: the slot width for a progress, natural width and
  spacing (rounded), the stagger delays for a batch, and the drop's translation at a time.
  Unit-test it in `tools/panel-arrival-test.js` (the suite picks up `tools/*-test.js` itself).
- disable(): stop every timeline, reset `translation_y` on every container it touched (only if
  the value is still the one it set), remove the clip, the later and all signals.

## Testing

- Unit: `gjs -m tools/panel-arrival-test.js`, `tools/run-unit-tests.sh`, `tools/lint.sh`.
- Probe (`tools/probe/focus.js`, or a new step listed in `tools/probe/coverage.json`): with Focus
  unpinned, start a session so the Focus chip appears in front of the notification bell. Over
  the following frames: the bell and Quick Settings containers don't move. The next item toward
  the clock side (a dummy indicator added for the step if no real one is visible) moves left in
  at least 3 distinct steps rather than one jump, and never moves back right. The Focus
  container's `translation_y` starts negative, goes positive (the 6 dp overshoot) and ends at 0.
  The final allocations equal those with animations off. With `enable-animations` off in the
  probe's private settings, the chip appears in one frame. Disable mid-arrival leaves
  `translation_y` 0 and no clip on the right box. No `JS ERROR`, CRITICAL or "Can't update
  stage views" lines. `PROBE_MODE=shots` saves a filmstrip of the arrival.
- Run at `PROBE_SCALE=1`, `1.6666667` and `2` with `MONITOR=2560x1600`.

## Rev 1: leaving (user request 2026-11-28)

The user asked for items to leave smoothly too, the same way for Andromeda's items and other
extensions' items ("yes", then "Yes happy with it" to a fading copy for every item). This
replaces Behavior 8.

1. **The gap closes** the way the Swoop Share chip's does: the leaving item's slot, plus the box
   spacing next to it, shrinks from its width to 0 over **250 ms** on STANDARD
   (`[0.2, 0, 0, 1]`). Items between it and the clock side slide back. Items on the screen-edge
   side don't move.
2. **A copy fades out in the gap.** When any right-box item hides (its owner sets it invisible:
   Andromeda's, stock or another extension's), a `Clutter.Clone` of its container takes its
   place, centered in the closing slot at the item's last size, and fades from the item's last
   painted opacity (255 for most; an item that faded itself out first, like the media chip, gets
   no copy) to 0 over
   **100 ms** (LINEAR, like the Swoop chip). It is not reactive and has no accessible role. It
   goes away when the gap has closed. No feature changes how it hides its button.
3. **Destroyed or removed items** leave nothing to copy: the item vanishes in one frame and only
   the gap closes, at the place it was. If a copied item is destroyed mid-leave, the copy goes
   away at once and the gap keeps closing.
4. **Coming back mid-leave.** If the item shows again before its gap has closed, the copy goes
   away and the item arrives as in Behavior 2-3, its slot opening from the gap's current width.
5. **No animation, as today,** under the same conditions as Behavior 6 (animations off, reduced
   motion, bar not on screen or moving, locked, a session mode change in the same turn).
   Disable, a monitor/scale/text-direction change, or the bar becoming unanimatable ends every
   leave at once: copies removed, gaps closed.
6. **Overflow.** An item that was hidden in overflow leaves without animation. The hidden-set
   decision reserves each closing gap's current width, so an item that comes back from overflow
   into the freed space appears in one frame as soon as it fits beside the still-closing gap; it
   never overlaps the gap or the clock side. (Amended after review: waiting for the whole gap to
   close left the bar visibly short of an item it had room for.)
7. Excluded items (Behavior 1: the overflow dots, the Swoop Share chips) are excluded here too;
   the Swoop chips keep their own leave.

### Implementation notes

- First confirm in a nested shell that a `Clutter.Clone` of a hidden (`visible = false`) panel
  button container still paints, as overview clones of minimized windows do. If it paints
  nothing, stop and report back; don't build a fallback.
- Gaps and copies live in `PanelOverflowLayout` / `PanelOverflowFeature`. A closing slot is keyed
  by the hidden child, or, for a removed child, by the sibling that was on its screen-edge side
  when it left (or the outer edge if none). Its width is `round(p * (width + spacing))` with `p`
  going 1 to 0, driven by a timeline like the arrivals. Detection (`notify::visible`,
  `child-removed`) only marks the change and queues the existing later; the clone is created,
  added and removed there, never in allocation. The copy's size is the item's last allocation
  (`allocation`, never `get_allocation_box()`).
- The copies are children the layout allocates in the gap (not counted as items, not hidden by
  overflow), or an overlay above the right box the later positions; pick whichever keeps
  allocation free of side effects. A copy keeps the source's last translation at 0.
- Unit test (`tools/panel-arrival-test.js`): gap math, a reopen from midway, the removed-child
  anchor choice.
- Probe: Focus ends (unpinned): the bell and Quick Settings don't move, the next item toward the
  clock moves right in at least 3 steps and never back, a copy of the Focus chip is on the stage
  with opacity going down to 0 and is gone at the end, and the final allocations equal the
  no-animation layout. Starting Focus again mid-leave removes the copy and reopens the slot. A
  dummy indicator hidden directly gets the same copy and gap; one destroyed directly gets only
  the gap. Same three scales as above.
