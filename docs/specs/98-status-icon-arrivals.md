# 98 — Status icon arrivals and leaves

User request (2026-11-29): "when system icons gets added onto the top power where power and ethernet
is, they should animate in, aka slide in like it's done in android. System icons includes features
like caffeine, bluetooth, etc"

## Today

The Quick Settings status icon row (`Main.panel.statusArea.quickSettings._indicators`, class
`.andromeda-status-indicators`, spec 05/96) used to snap whenever an icon showed or hid. This
included Bluetooth, Keep display on, VPN, the spec 96 Rev 2 headset icon and other extensions'
`addExternalIndicator` icons. The pill resized in one frame, moving its clock-side icons and the
right-box items beside it (notification bell, Focus chip, media chip). Spec 88 animates changes
to whole right-box items. Spec 98 animates the changes inside the pill.

## Android reference (AOSP `android-17.0.0_r1`)

`frameworks/base/packages/SystemUI/src/com/android/systemui/statusbar/phone/StatusIconContainer.java`,
`StatusIconState.applyToView`:

- A newly shown icon is put straight at its final place with alpha 0 and fades in:
  `ADD_ICON_PROPERTIES` = alpha, **200 ms**, **50 ms delay**.
- Icons whose distance to the container's end changed slide to their new place:
  `X_ANIMATION_PROPERTIES` = x, **200 ms**.
- Both use the default interpolator of `PropertyAnimator`: `Interpolators.FAST_OUT_SLOW_IN`
  = cubic-bezier **(0.4, 0, 0.2, 1)**.
- An icon that hides disappears at once ("Disappearing, don't do anything fancy"); the others slide
  back over the same 200 ms.

The row is end-aligned (screen-edge side), so icons on the screen-edge side of the new one don't move;
the ones toward the clock slide away from the screen edge.

## Behavior

1. **Which icons.** Any leaf of the status row (the same leaves spec 96 measures: `St.Icon`s and
   `St.Label`s inside the row's indicator groups, flattened, hidden actors skipped) that becomes
   visible while the row is on screen: the leaf itself or its group turns visible, or an actor is
   added to the row or a group already visible. Stock indicators, Andromeda's and other extensions'
   all count. A group that appears with several visible leaves at once (for example an icon + label)
   arrives as one unit.
2. **The space opens.** The room the arriving icon takes in the row (its box plus the visible gap
   spec 96 gives it, plus any change to its neighbor's gap) grows from 0 to its final size over
   **200 ms** on **(0.4, 0, 0.2, 1)**. So the pill widens smoothly, its clock-side icons slide away
   from the screen edge, and the right-box items left of the pill (bell, Focus, media chip) slide with
   it through the existing right-box layout. The pill's screen-edge end and the icons on the
   screen-edge side of the new one never move.
3. **The icon fades in in place.** The arriving icon sits at its final position relative to the
   screen-edge end of the row from the first frame (it doesn't move) and fades from opacity 0 to its
   normal opacity over **200 ms** after a **50 ms** delay, on the same (0.4, 0, 0.2, 1) curve
   (Android's alpha uses the same default interpolator). It may overlap the
   neighbor that is sliding away during the first frames, as on Android.
4. **No jumps.** On the first frame, existing leaves' glyphs, the QS container and the right-box
   items keep their painted positions exactly; an inner group box may differ by the changed margin.
   The last frame equals the static layout with animations off (same
   allocations, same inline styles as spec 96 leaves when nothing animates). Spec 96's gaps, the
   Rev 1 Bluetooth glyph and the Rev 2 headset icon are unchanged at rest.
5. **Several at once.** Icons that arrive in the same frame animate together, no stagger (Android
   runs them in one layout pass).
6. **Times** go through `motionTime()` and the Shell slowdown factor (`adjustAnimationTime`) like
   spec 88.
7. **No animation; the icon just appears**, when:
   - animations are off (`enable-animations`, Power Saver) or reduced motion is set;
   - the bar isn't on screen or is moving: spec 88's conditions (`canAnimateChip()` /
     `_canAnimateArrivals()`: locked, top bar unmapped, slid or faded by the fullscreen bar slide);
   - Andromeda or the Shell is starting up, or the change comes in the same main-loop turn as a
     `Main.sessionMode` `updated` (unlock), exactly like spec 88 Behavior 6;
   - the row itself has `translation_x !== 0` or `opacity !== 255` (`features/battery.js` animates
     both for the charging chip; never touch the row's own values).
8. **Leaving** (user 2026-11-29: "also animate icons sliding out when they leave") is the reverse of an arrival.
   (a) The room the unit took (box, spacing, change to its neighbor's gap) closes from what is displayed to 0 over **200 ms** on (0.4, 0, 0.2, 1), at once; the pill narrows, clock-side icons and right-box items slide back, the screen-edge side doesn't move.
   (b) For each leaf that was only hidden, a non-reactive copy stays at its last painted place and fades from its last painted opacity to 0 over the first **150 ms** on the same curve; it never moves and neighbors may slide over it.
   (c) Destroyed or removed units get the closing gap only; a leaf destroyed mid-leave loses its copy at once.
   (d) A unit shown again mid-leave arrives per 2-3 from the gap's current width; a unit hidden mid-arrival leaves from the space and opacity displayed.
   (e) Leaves in one frame run together; a leave and an arrival in one frame cross-fade and frame 0 holds per 4.
   (f) No animation under 7; the events in 9 end every leave at once (copies removed, gaps closed).
   (g) Scope as 11; the mirror snaps.
9. **Interruptions.** A hide and show or detach and reinsert before redraw restarts the arrival fade
   and opens the remaining space from the currently displayed width.
   If another icon arrives mid-arrival, each runs on its own clock and the first frame keeps the painted
   geometry of the running arrival. If the arriving icon's size or glyph changes
   mid-arrival, the row follows that change at once and the space keeps opening on the same clock.
   A monitor, scale, text-scale or
   text-direction change, the row becoming unanimatable (7), or disable() finishes every arrival and
   leave at once in its final state.
10. **RTL** mirrors it: the screen-edge side is the left.
11. **Scope.** The primary top bar's status row in the user session. The lock screen, GDM and the
    secondary display's mirrored pill (spec 84 `StatusMirror`) keep today's snap. The mirror must still
    end in the same state as the source (it must not copy any transient width, opacity or style the
    arrival sets on a source leaf: check `lib/statusMirror.js`).

## Implementation notes

- Part of `status-icons` (`features/statusIcons.js`), next to spec 96's gap code; no new key, no
  prefs row. Pure math in a new `lib/statusIconArrival.js` (timing constants, the curve, the slot
  size and fade opacity for an elapsed time, the jump-free start/end values), unit-tested in
  `tools/status-icon-arrival-test.js` (picked up by `tools/run-unit-tests.sh`).
- Detection only marks candidates and queues one `Meta.later_add(BEFORE_REDRAW)` (share spec 96's
  coalesced later if that fits). Never start, change or stop an arrival from allocation,
  `notify::width`/`notify::allocation` or a map/unmap handler. Spec 96 already watches `visible`,
  child-added/removed on the row and its groups; reuse those triggers.
- **Mechanism: an arrival deficit on the container's layout.** (A fixed `width` on the leaf was tried
  first and fails: St.Icon's BinLayout aspect-fits the texture smaller, St.Label ellipsizes;
  see `98-codex-notes.md`.) No leaf ever gets a fixed or narrower width.
  - `StatusArrivalLayout extends Clutter.BoxLayout` (`GObject.registerClass`). St 51 only accepts a
    `ClutterBoxLayout` (or subclass) as an `St.BoxLayout`'s manager and only calls spacing/orientation
    on it, so restyles keep working. It holds the remaining whole-px space per child and its total,
    `_arrivalDeficit`.
  - `vfunc_get_preferred_width`: `[min, nat]` from super; `m = max(0, min - d)`; return
    `[m, max(m, nat - d)]` (natural never below minimum: fatal Clutter-ERROR).
  - `vfunc_allocate` walks inward from the screen edge while space is opening or closing. Each child
    gets its full natural allocation and claims its current span in the row. Arrivals share the
    fixed anchor of their batch. The stock allocator takes over when the last slot closes or opens.
  - Install it once per affected container K: the row (`_indicators`) at `_startGaps`, a group when
    one of its children arrives or leaves. Keep it until disable() or until K leaves
    the gap tree. If `K.layout_manager` is still ours, copy the layout properties back and restore the
    original manager. Never touch a destroyed K (`_deadActors` pattern).
  - St 51 adds one harmless native `notify::orientation` handler to each restored stock manager per
    enable/disable cycle because GJS cannot safely identify the handler added by that swap.
- **Start handoff**, inside spec 96's existing `_syncGaps` later:
  1. Build the tree and the final gaps as today. Record every shown node, its parent, following
     siblings in child order and its natural width with its own layout deficit added back. Keep
     the previous leaf order and ink measurements for the next sync.
     A node is shown when it and all its ancestors up to the row are visible. The first sync has no
     previous map and starts no arrivals.
  2. A unit is a newly shown node with at least one shown leaf. Its parent K must be the row or a
     node that was shown in the previous sync. It snaps if K cannot lay out an arrival.
  3. Apply spec 96's final margins to every leaf exactly as today (spec 96 code unchanged). This is the
     only restyle of an arrival; there is none at the end.
  4. Round the new unit's natural width and its share of K's spacing to a whole-px slot. The first
     existing leaf after a run of new leaves can gain or lose part of its spec 96 margin. The neighbor's
     signed margin change is added to the unit's slot; S is fixed at start. The baseline includes
     running arrivals and accounts for any same-turn departure.
  5. Set the new unit's opacity to 0, reserve its starting deficit and start the clock in the same later.
- **Leaving slots.** A single 200 ms timeline drives each leave. Its remaining width is a negative
  slot on the first following sibling still visible in the same container. If none remains, the
  container applies the slot before the first allocation from the screen edge. Slots add to the
  signed layout deficit. The leave contributes a negative anchor offset for arrivals on its clock
  side, using the first surviving edge-side leaf from the previous order.
- **Leaving copies.** Reuse Spec 88's `PanelLeaveCopy` from `lib/leaveCopy.js`. Put one above
  `panelBox` in `uiGroup` for each hidden leaf still attached to the panel with nonzero paint
  opacity and a nonempty stored allocation. Position it using the stored allocations up the parent
  chain, rounded to whole pixels. Remove it at 150 ms, on source destruction or when the leave
  finishes early. Ignore `notify::mapped` during clone painting.
- **Each tick** (timeline `new-frame`): the unit's remaining deficit follows `round((1 - p) * S)`,
  and its opacity follows the fade. K subtracts the remaining space it owns from its preferred width.
  The layout keeps the arriving actors at their anchors without changing their translations. The
  moving siblings, QS pill and bell follow the newly available space through the existing panel layout.
  At p = 1 every deficit is zero and the allocations match the static layout. On completion restore
  opacity if it is still ours and drop the record.
- **What snaps instead:** a leaf arriving inside a visible container that isn't a horizontal
  `St.BoxLayout` whose manager is exactly `Clutter.BoxLayout` or ours (another extension's wrapper or
  custom layout), or is inside a homogeneous box. A margin change landing on a leaf in a homogeneous
  or foreign-layout group applies there at once. A unit with `S <= 0` gets the fade only.
- The QS pill's own spec 88 handling: the pill is a right-box child that is already visible, so spec
  88 doesn't treat its widening as an arrival. Make sure PanelOverflowLayout keeps laying it out at
  its current natural width each frame (spec 88 Behavior 7's "natural width changes" path must not
  start a second ease on top of this one). The overflow decision may move a right-box item into the
  dots while the pill widens, as it would with the final width.
- disable(): stop every timeline, destroy all copies, zero every deficit, restore opacity if it is
  still ours, restore the original layout managers, and remove signals and laters.

## Checks

- Unit: `gjs -m tools/status-icon-arrival-test.js` (curve values at a few times, delay, S for an insert
  with a neighbor gap change, a first-leaf insert, two adjacent arrivals, an arrival with a same-turn
  departure, and a nested arrival's anchor. Check leave frame values, frame-0 geometry with negative
  slots, and a same-turn icon swap in LTR and RTL),
  `tools/run-unit-tests.sh`, `tools/lint.sh`.
- Probe: new step `statusIconArrival` in `tools/probe/probe-ext/extension.js`, listed in
  `tools/probe/coverage.json` (features/statusIcons.js, lib/statusIconArrival.js, lib/leaveCopy.js). With a dummy
  `St.Icon` added to a visible group (or a dummy `QuickSettings.SystemIndicator` added with
  `addExternalIndicator`), hidden, then shown:
  - over the following frames the power icon (screen-edge side) and the QS container's screen-edge
    edge don't move; a clock-side icon and the notification bell's container move away from the screen
    edge in at least 3 distinct steps and never move back;
  - the dummy's opacity is 0 for the first frames, then rises to 255;
  - the final allocations of every leaf and the QS container and every leaf's style equal those with
    `enable-animations` off in the probe's private settings, where the icon appears in one frame;
  - the QS container's width on the first arrival frame equals its width the frame before;
  - the arriving leaf's allocation width equals its natural width on every frame;
  - no leaf `style` changes between the start and the end of the arrival;
  - hiding mid-arrival starts from the displayed width and paint opacity. Disabling during motion clears
    slots and copies, restores opacity and stock layout managers, and leaves translations at 0;
  - on leave, the power icon and the pill's screen-edge end hold position, while the clock-side icon
    and bell slide toward the edge in at least three steps and never move away. Frame 0 holds surviving
    geometry and the final layout equals the layout with animations disabled;
  - the hidden leaf keeps a stationary copy whose opacity falls to 0. Removing or destroying a
    visible leaf closes its gap without a copy. Destroying a hidden leaf drops its copy immediately;
  - pause the clock for exact geometry checks when hiding mid-arrival and showing mid-leave. A re-show
    removes the copy and opens from the current gap width. Disabling mid-leave removes the copy from
    `uiGroup`;
  - batched and overlapping arrivals keep existing leaf, row, QS container and bell geometry on
    their first painted frame, including across indicator groups;
  - pause the running timeline and paint once before taking the baseline for an exact comparison.
    Resume a timeline that still owns its arrival after capturing the first frame. Same-turn
    reappearances restart their fade and hold the baseline geometry;
  - resizing an arriving leaf keeps the same record and timeline and settles to the static layout;
  - a leaf joining an arriving group on its clock side keeps one painted x while fading;
  - the first leaf in a visible padded empty group leaves the pill width unchanged on frame 0;
  - a homogeneous box snaps.
  - with Quick Settings open, arrivals and leaves animate over several frames while the menu holds its
    position and size. Opening and closing the menu mid-arrival preserves the running motion.
  - no Shell `JS ERROR` or CRITICAL lines, and no "Can't update stage views" lines diagnosed under
    `Main.panel`.
  `PROBE_MODE=shots` saves a filmstrip.
- Run at `PROBE_SCALE=1`, `1.6666667` and `2` with `MONITOR=2560x1600`.

## Rev 3 — Animate while Quick Settings is open (user, 2026-11-30)
User: "the animations on the top bar is missing (when activating caffeine or other top bar items occupy)". Turning
Keep display on, Bluetooth, Focus, etc. on from Quick Settings is the common case, and Behavior 7's "Quick Settings'
menu is open or opening" made every one of those snap. User picked **animate live** over "play when it closes".
- Behavior 7: drop the Quick Settings bullet. With the menu open or opening, status row arrivals and leaves animate
  exactly as with it closed. All other no-animation conditions stay (animations off, reduced motion, bar off screen or
  moving, startup/unlock turn, row translated or faded).
- The same goes for spec 88's right-box items (the Focus chip's `_canAnimateItem` QS check in
  `features/panelOverflow.js`) and spec 100's top-bar icon motion: with QS open the icon plays its tile motion in the
  top bar at the same time as the tile.
- The Quick Settings menu must not move or resize while the pill narrows or widens under it; if it is anchored to
  the pill, keep its position for the open menu.
- Opening or closing the menu mid-animation no longer settles it.

## Rev — Reserve the animated group's full width (2026-12-07)

At scale 2 the probe caught status leaves shifting together while their opacity was still rising.
A group's stock minimum could let its parent allocate less width than the animated layout uses
for full-width leaves. While slots are active, request the occupied natural span in stage pixels
as both widths. Restore the stock size request when the slots are gone.

## Rev — Keep a late leaf at its final slot (2026-12-07)

At scale 2, a leaf joining an arriving group could shift 31 px after its fade became visible.
The animated row used its content edge even when the occupied minimum span extended farther,
where stock layout places the group once the outer slot opens. Use that same edge from the
first frame so the leaf holds its position throughout the fade.

## Rev — Sample interrupted slots at a fixed timeline position (2026-12-07)

The interruption probe could miss its polling window and try to pause an arrival that had
already finished. It now pauses the fixture timeline on the first painted frame, advances it
to a partial slot, and samples that frame before interrupting. Missing or replaced records
fail the setup check. The probe resumes the paused timeline if it still owns the slot.
