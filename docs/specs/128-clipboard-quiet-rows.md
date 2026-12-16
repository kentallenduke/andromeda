# 128 Clipboard redesign: Quiet rows with number keys

User request 2026-12-12 ("let's redesign the clipboard"); direction A plus B's number keys picked the same day.
Mockup: the "A+" section (and "A" for hover, empty and right to left) in
https://claude.ai/artifact/5Vn7pCNG8DP4EXPtdaHbwP. Where this spec and the mockup differ, the spec wins; the
differences are listed at the end.

Replaces the look in spec 08 "Clipboard", the pin button and row order details of its Rev 2, and its 2026-11-06
scrollbar. Everything else in spec 08 stays: history and pin limits, storage, private copies, the empty-paste nudge,
pasting only into the window that had focus. Build after spec 127 (Stash) is on master: this uses its
`addMenuPanel` changes, its clear-list icon and its round pin. The desktop clipboard widget and Quick Insert don't
change.

## What was wrong

- A 44 px pin circle and a × on every row were the loudest thing in the popup and left about 200 px for the text.
- Links, text and files looked the same.
- The accent row for the newest copy was heavy and competed with the selection.
- A centered title, an instruction line and a full-width Clear all framed at most five recent items.
- The list was cut flat, with the scrollbar in its own gutter.
- With pins, the popup opened with the first pin focused, so Super+C, Enter pasted a pin and not the newest copy.

## Panel and header

1. Both popups (Super+C at the pointer, and the top bar button's menu) use the shared panel of specs 118/119/127
   (`addMenuPanel`): radius 36, padding `14px 0`, shared color and soft shadow, start-aligned title "Clipboard".
   376 wide outside.
2. Header buttons, start to end:
   - **Clear** (`andromeda-clear-list-symbolic`, from spec 127), accessible name "Clear recent items". Does what Clear
     all does today: empties Recent and the system clipboard, keeps pins. Visible only while Recent has items.
   - **Settings** (`andromeda-settings-symbolic`), accessible name "Clipboard settings". Closes the popup and opens
     preferences, as today.
   Each shows a tooltip with its accessible name on hover while the popup is open, like Stash.
3. The instruction line and the Clear all footer go away.
4. The header stays fixed and the list scrolls under it. The list is at most 420 tall, less when the work area is
   smaller (today's `_syncScrollHeight` rules, with the header in place of heading and footer). It fades at its edges
   (`vfade`). **The scrollbar never covers an item** (user request 2026-12-12). The scroll view spans the whole panel
   width and the rows have 14 px side margins; the overlay scrollbar runs in the end margin. It keeps
   `andromeda-card-scroll` and `bindCardScrollbar`, but that style's 7 px outer margin plus the 10 px bar reaches 17 px in
   from the edge, over the rows. In this panel the outer margin is 2 px, so the bar covers 2 to 12 px and stays 2 px clear
   of the rows even when wide. Mirrored in right to left. Stash (spec 127) uses the same value.
5. The header is built once per popup. A refresh rebuilds only the list. `_refresh()` also calls the panel's `sync()`.

## Rows

Order as today: "Pinned", then "Recent". Both headings show only when both groups have items. Headings: 9pt, weight 600,
secondary text color, start edge 30 px from the panel edge, 6 px above and below.

Each group is one connected list: tile color, 2 px apart, outer radius 20, inner radius 4. A row: min height 52, padding
`8px 14px 8px 10px`, spacing 12. From start to end:

1. **Lead.** A 32 px circle in Stash's icon container color (see States) with a 16 px symbolic glyph for text, link, one file or several files. An
   image, or a copy made only of image files, has a 68x44 picture instead, radius 14, 6 px from the row's top, start and
   bottom edges, cropped to cover. The picture is decoded for that size at the monitor's physical resolution.
2. **Text.** Title 10.5pt weight 400, up to 2 lines, end ellipsis. Detail 9pt, secondary text color, 1 line, end ellipsis.

   | Copy | Title | Detail |
   |---|---|---|
   | Text | the text preview, as today | none |
   | Link | the host | path and query as written; none when there is only `/` |
   | Image | "Image" | `1600 × 1000`, the picture's own size |
   | One file | file name | `File · Documents` (parent folder's display name) |
   | Several files | `Budget draft.ods and 2 more` | `3 files · Documents`; without the folder when they differ |
   | Pinned file that is gone | file name, dimmed | "Missing" |

   - A copy is a **link** when the whole trimmed text is one `http` or `https` address with a host and no spaces. Only the
     look changes: pasting, hashing and storage still use the text. User names and passwords in an address never show.
   - The picture's size is read once per item and kept in memory only (not in `pins.json`). Its line keeps its height
     until the size is known, so the row doesn't jump. If it can't be read, the line shows the file type ("PNG").
3. **End.** One of: the round pin (pinned), the number (recent), or nothing (newest).

**Newest copy.** The row whose item Ctrl+V would paste has a small "Ctrl+V" keycap under its text: 8.25pt weight 600,
icon container fill, secondary text color, radius 6, padding `1px 6px`, 4 px below the text. No accent fill. It can be a pinned row. Clear empties the
system clipboard, so afterwards no row has the keycap until the next copy (today a pinned newest item keeps it).

**Pinned.** A 28 px accent circle with the filled pin in `onPrimary`, 10 px from the end. Same style as Stash's.

**Number.** A keycap at least 22 wide and 22 tall: 9pt weight 600, icon container fill, secondary text color, radius 7, padding
`0 6px`, centered under the pins above it (its center 24 px from the row's end).

### Buttons on a row

× (remove) and pin, 32 px circles with 16 px icons, 2 px apart, 8 px from the end, × first. On a pinned row the pin is the
accent circle and doesn't move. They show on:
- pointer hover over the row;
- keyboard selection, once the user has pressed an arrow key or Tab in this opening;
- a long press or right-click on the row, which selects it and doesn't paste.

They take the place of the number. They lie over the end of the text on a fill that matches the row's current state color,
with a 26 px fade from transparent on the text side, inset 2 px so the row's focus ring stays whole. Hidden buttons have
opacity 0 and are not reactive, so a tap there pastes. Accessible names: "Remove item", "Pin", "Unpin". With 25 pins the
pin button is insensitive, as today.

### States

Hover and keyboard selection 8% text color over the tile, pressed 12%, with the same fills as a Stash row. The lead circle and
both keycaps use the icon container color and take their own 8% and 12% step with the row, as Stash's file icons do: in the panel
color they disappeared on a hovered row (seen in a nested shell, 12-12). The selected row has the 2 px inset accent ring.
When the popup opens, the newest row has the ring only: no tint and no buttons.

## Keyboard

1. **Opening.** Super+C selects the newest copy's row, in Pinned or Recent, and scrolls it into view. Without one, the
   first Recent row, else the first pin, else the header. The top bar menu opened by pointer selects nothing; the first
   Up or Down selects the same row. Opened by keyboard it behaves like Super+C. An Enter or Space pressed before the
   list is first drawn pastes that row too; it never reaches Clear. A held key does nothing until then.
2. **Numbers.** Put the newest copy first, wherever it is, then the other Recent rows from top to bottom. Pressing that
   position's number pastes the item, whatever is selected:
   - 1 is always the newest copy, marked "Ctrl+V";
   - the others show 2, 3, 4 and 5, and 6 when the newest copy is a pin and Recent is full;
   - with no newest copy, Recent starts at 1 and shows it.
   Pins that aren't the newest copy have no number.
   Number row and keypad both work. On layouts where the number row needs Shift (French), the plain key works too, by key
   position. With Ctrl, Alt or Super held the key is left alone. A number with no item does nothing. A missing file does
   nothing.
3. Up and Down move between rows across both groups and wrap, as today. Right (Left in right-to-left) goes from the row to ×
   and then the pin, and Left goes back. Tab goes through the same stops. Enter or Space pastes, or presses the button.
4. Delete removes the selected item, the same as its ×.
5. After an item is removed, pinned or unpinned, the popup stays open. The selection stays on the same item after a pin
   change. After a removal it goes to the row that took its place, else the one above, else the header. The buttons stay
   showing if they were.

## Empty

One tile, radius 20, 14 px side margins: a 44 px circle in the icon container color with a 20 px clipboard glyph, "Nothing copied yet"
(10.5pt weight 600) and "Text, links, images and files you copy show up here." (9pt, secondary text, centered, wraps).

## Colors

Roles only: panel, tile, primary, onPrimary, text, secondary text. `features/dynamicColor.js` emits them for both schemes and
`stylesheet.css` has the neutral static fallback. New rules use `andromeda-clipboard-*` classes. Delete the
`chromeos-clipboard-*` rules that nothing uses afterwards, and `chromeos-popup-header*` and `chromeos-tote-pin*` if Stash
no longer uses them either.

## Accessibility

A row's accessible name is its title and detail, plus "Ctrl+V pastes this" on the newest copy and "press 3" style text for a
numbered row, each written as one whole sentence or template. Headings name their groups.

## Tests and probe

- New pure module `lib/clipboardRows.js` with unit tests (`tools/clipboard-rows-test.js`): link detection (plain, with query,
  credentials, trailing text, other schemes, very long text); title and detail for every kind in the table; number
  assignment with a recent, a pinned and no newest copy, and full Recent; the key to number mapping (number row, keypad,
  French layout, modifiers); which row is selected after opening, removal and pin changes.
- Update `tools/capture-clip-widgets-test.js` for the preview size and radius.
- Probe step `clipboard`: the existing cases through the new markup, plus: opening with a pin selects the newest copy; the
  buttons are hidden on opening and show after Down; they don't overlap the ring; key 3 pastes the third item into a
  focused entry; Delete keeps the popup open with the next row selected; Clear hides itself. With a list long enough to
  scroll, the scrollbar's allocation doesn't intersect any row's, at rest and wide, in both directions. Update
  `clipboardEmptyPaste`, which looks for the Clear all button. Shots: light, dark, hover, many pins, empty.
  Scales 1, 1.6666667 and 2, Large Text 1.5, and right to left.
- What's New and the Clipboard history tip: mention the number keys.

## Differences from the mockup

- Clear is hidden when there is nothing to clear, as in Stash; the mockup dims it.
- The scrollbar runs beside the rows; the mockup draws it over them.
- Inner corners are 4 as in Stash; the mockup has 6.
- 1 pastes the newest copy; the mockup doesn't show that.
