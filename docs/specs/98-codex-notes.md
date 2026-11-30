# Spec 98 — Fixed-width arrival findings

The proposed width ease can reserve the opening space in the row, but it also
narrows the allocation used to paint the arriving leaf. A leaf added to an
already visible group is enough to reproduce the conflict between the opening
slot in Behavior 2 and the fade in place in Behavior 3.

- **Icon.** `St.Icon` centers its texture actor with `ClutterBinLayout`. The
  bin uses `clutter_actor_allocate_align_fill()`, which limits the texture's
  allocation to the available width. The texture uses aspect-fit content
  gravity, so a square glyph shrinks when that width is less than its natural
  width. Turning off `clip_to_allocation` leaves the texture allocation
  unchanged. `translation_x` can align the center, but the glyph still grows
  during the fade. [St.Icon](https://github.com/GNOME/gnome-shell/blob/51.1/src/st/st-icon.c)
  [Texture cache](https://github.com/GNOME/gnome-shell/blob/51.1/src/st/st-texture-cache.c)
  [Clutter bin layout](https://github.com/GNOME/mutter/blob/51.1/clutter/clutter/clutter-bin-layout.c)
  [Clutter actor allocation](https://github.com/GNOME/mutter/blob/51.1/clutter/clutter/clutter-actor.c)
- **Label.** `St.Label` allocates its `ClutterText` in the label's content box
  and defaults to end ellipsization. The text layout uses that allocation to
  shape the line. Translation cannot recover characters lost to ellipsization.
  Turning ellipsization off still lets `ClutterText` clip a line that exceeds
  its allocation. [St.Label](https://github.com/GNOME/gnome-shell/blob/51.1/src/st/st-label.c)
  [Clutter text](https://github.com/GNOME/mutter/blob/51.1/clutter/clutter/pango/clutter-text.c)

With no net gap change, at 100 ms the slot is 77.56% open and the arriving
leaf's opacity is 60/255. A 24 px icon then gets a 19 px slot, so it is already
visible while undersized. A display-free GJS check using `lib/easing.js` and
Pango also confirmed that a 36 px `100%` label in Sans 11 is ellipsized at the
corresponding 28 px width.

The spec 96 margins are a separate constraint on the handoff in Behavior 4.
For example, in LTR the gap before a surviving screen-edge neighbor can grow
from 0 to 6 px on insertion. Applying its final margin at the start reserves
6 px even with a zero-width arrival, moving the clock-side leaves. Keeping the
old margin until the end and folding the difference into the arriving width
preserves the row's total width at both endpoints. At the handoff the arriving
leaf's own allocation still loses those 6 px.

`QuickShareChip.vfunc_allocate()` supplies a separate full-width allocation
for its content during the chip's width ease. The suggested status-icon
mechanism has only the leaf's stock allocation in the already-visible-group
case. A full-size fade would need an independent paint allocation. Work
stopped at the spec's mechanism check.
