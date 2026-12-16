# 127 Stash redesign: Shelf

User request 2026-12-12 ("Let's redesign stash"), direction A picked the same day.
Mockup: A1 to A6 in https://claude.ai/artifact/YCV8rcxWSQCXvFM5Dnp82C. Where this spec and the mockup
differ, the spec wins; the differences are listed at the end.

Replaces the look in spec 08 "Tote". Behavior from specs 08, 17 (drag-out) and 87 (downloads) stays
unless it is named here. Internal names (`tote`) stay.

## What was wrong

- With one capture and nothing pinned, the pin hint was the largest thing in the popup.
- A lone capture was a 112x72 tile beside dead space, and a dark one had no edge.
- The item menu had the panel's color and no edge, so the two merged.
- Files had no size or age, and every action but Pin was behind right-click.

## Panel and header

1. The popup uses the shared panel of specs 118/119 (`addMenuPanel`, `lib/menuPanel.js`): radius 36,
   padding `14px 0`, shared panel color and soft shadow, start-aligned title "Stash".
   Width 376 outside. `chromeos-tote-menu` stays on the box for the feature's own rules.
2. `addMenuPanel` actions may carry `activate()` in place of a stock `item`, and a `visible()` test that
   is combined with the existing `allowSettings` test. The returned object gets `sync()` to apply both
   again. Keyboard and Accessibility keep their behavior.
3. Header buttons, start to end:
   - **Clear** (`andromeda-clear-list-symbolic`, new), accessible name "Clear unpinned items". Takes
     every unpinned recent item off the list, finished downloads included. It never deletes a file, never
     touches pinned items, and leaves running, paused and failed downloads alone. Visible only while
     there is something it would take off.
   - **Open Files** (`folder-symbolic`, as today), same action as today.

   Each shows a tooltip with its accessible name on hover while the popup is open.
4. The header stays fixed; the blocks under it scroll (max height 560, as today). Side inset 14.
   **The scrollbar never covers an item** (user request 2026-12-12). The scroll view spans the panel's full
   width and the content has the 14 px side inset, so the bar runs in that margin. It uses the card scrollbar
   (`andromeda-card-scroll`) with a 2 px outer margin in place of 7: at its full 10 px width it covers 2 to 12 px
   from the panel edge, 2 px clear of the rows. Mirrored in right-to-left. Spec 128 (Clipboard) uses the same values.
   Stash and the tray button's menu close when the work area differs from the one they opened in; an item menu always
   closes with Stash. A late `workareas-changed` about that same area leaves them open (after a scale change the
   taskbar's signal follows its strut).
5. When nothing is left the popup closes and the button hides, as today. There is no empty state.

## Sections

Order: Pinned, Screen captures, Downloads. An empty section is hidden, heading included.
Headings: "Pinned", "Screen captures", "Downloads"; 9.75pt weight 600, secondary text color, start edge
30 px from the panel edge (the title's edge), 6 px above (0 for the first), min height 28.

**Hint.** With nothing pinned, the last line of the popup is a 14 px pin glyph and "Pin a file to keep it
here longer than 24 hours." (9.375pt, secondary text, wraps). It goes away with the first pin.

### File rows (Pinned and finished downloads)

- One connected list: tile color, 2 px apart, outer radius 20, inner radius 4, min height 52,
  padding `6px 8px 6px 6px`, spacing 10.
- A 40 px round icon container with a 20 px symbolic file-type icon (the icon the running download rows
  already use). Files with a thumbnail keep their icon here; thumbnails are for captures.
- Name (10.5pt, weight 500, one line, middle ellipsis) over a detail line (9.375pt, secondary text, one
  line, end ellipsis):
  - pinned file: `Documents · 4.8 MB` (parent folder's display name, size); pinned folder: the parent
    folder's name alone;
  - finished download: `18.3 MB · 1 hr ago`.
- Row height comes from the text's preferred height, so Large Text grows it.

### Running, paused and failed downloads

Same list and icon container, min height 64. Text, states, bar, and the pause, resume and cancel buttons
stay as in spec 87. The progress bar is 4 px, 5 px under the detail line.

### Screen captures: the mosaic

At most 3, newest first, 348 px wide, 2 px gaps, outer corners 20 and inner corners 4:
- 1 capture: 348x150.
- 2 captures: two halves, 173x108.
- 3 captures: the newest 231x148 at the start; the other two 115x73 stacked at the end.
Right-to-left mirrors positions and corners.

Each tile:
- A 1 px outline inside the edge (text color at 14% dark, 18% light) over the picture, so a black or
  white capture always has an edge.
- The picture covers the tile. It is shown whole instead, centered on the tile color, when covering
  would crop away more than half of it or enlarge it more than 2x (logical px per image px). Shown
  whole, it is also never enlarged more than 2x.
- A pill at the bottom start (7 px in, min height 22, radius 11, padding `0 9px`, 8.625pt weight 500,
  panel color at 90%): the age. A video has a 10 px play glyph before the age; the old 32 px play badge
  goes away. The pill never grows past the tile; its text ellipsizes.
- **Sharpness.** Captures in the mosaic need a picture decoded for the tile at the monitor's physical
  resolution. Today's 208x160 decode stays for everything else (top bar previews, other recents). Only
  the captures shown get the larger decode, it is dropped when they leave the mosaic, it goes through the
  existing thumbnail queue, cancellable and record identity checks, and the small picture shows until it
  arrives. Videos use the largest thumbnail available.

### Ages

"Just now" under a minute, then `2 min ago`, `1 hr ago`; whole units, rounded down, from the item's `added`
time. Nothing is older than 24 hours, so there are no days. Computed when the popup opens and when its
content refreshes while open. No timer. The function is pure and unit-tested.

## Actions on an item

1. Hover, drag-hover or keyboard focus inside the item shows its buttons; at rest they have opacity 0
   and keep their space. Pointer and focus rules are today's pin rules.
   - Capture: Copy, Pin, More at the top end, 6 px in, 4 px apart, 30 px circles filled with the panel
     color and a 1 px outline.
   - Unpinned file row: Pin, More; 36 px, transparent, 8% / 12% state layers.
   - Pinned file row: More, then the pin. The pin is always visible: a 28 px circle in the accent color
     with the filled pin in `onPrimary`, in a 36 px button. It does not move on hover.
   - For a pinned capture, the order is Copy, More, Pin. The pin is always visible and accent-filled.
2. Accessible names: "Copy image" or "Copy", "Pin" or "Unpin", "More actions". An item's accessible name is
   its file name plus its detail line or age.
3. More, right-click, Menu and Shift+F10 open the item menu: anchored to the More button when it was
   used, otherwise to the item.
4. The buttons sit in one container, which is what `ToteDragSurface.addItem()` gets as `pin`: the drag
   window must never cover any of them, and the rest of the item still clicks and drags.

### Item menu

Show in folder (`andromeda-folder-shortcut`), Copy image or Copy (`andromeda-copy`), Send to nearby
device… (`andromeda-quick-share`), Pin or Unpin (`andromeda-pin`, `andromeda-unpin`), one separator, Remove
(`andromeda-remove`; unpinned items only, with its separator). When each entry shows, and what it does,
is unchanged.

The surface has radius 22, padding 6, a 1 px outline as on the tiles, and the popup soft shadow. The round
icon container supplies the fill in both schemes, with an 8% text layer in dark mode. Entries:
min height 40, radius 16, 20 px icon, 12 px spacing, 8% / 12% state layers. These rules are scoped to this
menu; other menus keep their look.

## Keyboard

- However Stash is opened from the keyboard (Enter, Space or Down on the tray button, or Left/Right from another
  open menu), focus starts on the first item, never on the header: Enter twice must not clear the shelf.
  When no item has a focusable main button, focus starts on Open Files.
- While Stash is open, Down from the tray button, the popup itself, or either header button focuses the
  first item's main button. If no item has a focusable main button, Down follows the stock path.
- Up and Down from an item's main button or any of its actions move to the previous or next item's main
  button. The order is Pinned, then Screen captures newest first, then Downloads, in both text directions.
  Down on the last item keeps the current focus. Up from the first item focuses Open Files, also when that item is scrolled out of view.
- A live download's main button is Pause or Resume when available, otherwise Cancel. Rows without a
  visible action are skipped.
- Left, Right, Tab, Menu and Shift+F10 keep their existing behavior in both text directions.

## Colors

Roles only: panel, tile, icon container, primary, onPrimary, text, secondary text, error.
`features/dynamicColor.js` emits them for both schemes; `stylesheet.css` has the neutral fallback for static
dark and light. Keyboard focus is the project's 2 px inset ring.

## Clipboard is not part of this

Clipboard shares `chromeos-popup-header`, row rules and `chromeos-tote-pin` with Stash and is being
redesigned separately. Its look must not change here. Stash gets its own pin class where the two would
otherwise diverge.

## Tests and probe

- Unit: age text at its boundaries; detail lines; mosaic rectangles and corners for 1 to 3, both
  directions; cover or whole for a normal, a tiny (199x141), a very wide and a tall picture; what Clear
  removes and keeps, and which item Up or Down selects. Keep this logic in a pure `lib/` module.
- Update the tests that pin the old padding, classes and play badge.
- Probe step `toteShelf`: opens Stash with one, two and three captures (one black, one video), a pinned
  file and a running download; checks widths, that tiles fill the row, that the buttons show on focus, that
  no button overlaps the drag rectangle, the item menu's class, and Clear. It checks that Down enters at the
  first item's main button, moves from a capture's Pin to the next item, and stays on the last item, and that
  hovering Clear shows its tooltip. With enough items to scroll it checks that the
  scrollbar (also when wide) and the items do not intersect, in both text directions, and every row gets
  at least its natural height for its allocated width. Shots in `PROBE_MODE=shots`.
  Scales 1, 1.6666667 and 2, and Large Text.
- Memory: the larger decodes exist only for shown captures.

## Differences from the mockup

- No empty state (A5): the button hides when Stash is empty.
- A video shows its age, not its length: Stash has no length without a new media probe.
- "Just now" is added for the first minute.
