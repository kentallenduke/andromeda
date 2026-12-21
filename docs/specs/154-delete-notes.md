# 154 Delete a note

User request 2026-12-20 (the user lifted the v58 feature freeze for this one feature: "yes, this is critical"). Testing
spec 153 in a nested shell, the user found no easy way to delete a note. Nothing in Andromeda could ever delete one;
only Glint's and the screenshot shelf's Undo removed the note they had just made. Screenshot notes make this urgent.

## Where
- **Note widget** (`kind: 'note'`): its right-click menu (`features/desktop.js`, the `item.kind === 'note'` block ~3410)
  gets **"Delete note"** (icon key `trash`) after Rename. Not shown while the widget is locked.
- **Notes list** (`kind: 'note-collection'`): right-clicking a row adds **"Delete note"** (icon `trash`) as the first
  item of the widget's menu, for that row's note. Pass the picked actor from `secondaryClick(target)` (desktop.js ~672,
  which already hands it to `showThumbnailMenu`) to `itemMenu`; the list content answers `noteIdAt(actor)` (the row
  containing it, else null). Right-clicking outside a row shows the menu as today.
- **Keyboard:** Delete (`KEY_Delete`, `KEY_KP_Delete`) on a focused Notes list row deletes its note. A focused row keeps
  focus on the next row after the list rebuilds (or the previous one if it was last).
- Nothing else changes: no delete in Quick Settings note, Quick capture find, or the note chooser dialog.

## What happens
- One step, no confirmation dialog. The desktop snackbar says **"Note deleted"** with **Undo**, through the existing
  removal/undo path (`_beginRemoval`, `_showSnackbar`, `_undoRemoval`), like "Item removed".
- The note leaves the store. Every Note widget showing it (`config.noteId === id`) is removed from the desktop too, so
  none of them switches to another note. The Notes list rebuilds without it.
- **Undo** puts back the same note (same id, fields and place in `notes.notes`) and those widgets at their positions
  and sizes. `quickNoteId` and Quick note text return to what they were.
- **Image** (spec 153): the PNG stays on disk while Undo is possible. It is deleted when the removal can no longer be
  undone (snackbar timed out or dismissed, replaced by a newer removal, or `disable()`), and only if no note names it.
  If the Shell stops first, the orphan cleanup at the next load removes it.
- Store API (pure model work in `lib/notesModel.js` / `lib/desktopStore.js`): `takeNote(id)` removes and returns
  `{note, index, quickNoteId, quickNote}` without touching files; `restoreNote(taken)` puts it back; Glint's and the
  shelf's existing `deleteNote(id)` keep their behavior.

## Checks
- Unit: take + restore round-trips a note (text, checklist, spans, color, image, updated, index) and `quickNoteId`;
  restoring after another note was added keeps both; take of a missing id returns null.
- Probe (desktop step that already builds note widgets; add to `tools/probe/coverage.json`): Note widget menu has
  "Delete note" and not when locked; deleting removes the note and its widget; Undo brings both back in place;
  Notes list right-click on a row offers "Delete note" for that row and deletes it; Delete key on a focused row
  deletes it and focus moves on; an image note's PNG survives until the snackbar ends, then is gone; after Undo it stays.
  Scale 1.667 and Large Text at least.
- By hand after a logout: delete a screenshot note from the Notes list, Undo, delete again and let it time out.

## Known limits
- Deleted notes are not kept in a trash: after the snackbar ends they are gone.
- The desktop's Undo snackbar ("Note deleted", "Item removed") hides over a fullscreen app (spec 24 guard); its timer
  keeps running, so switching to a fullscreen app right after a delete can let Undo expire unseen.
- Holding Delete deletes one note: key repeats are ignored.
