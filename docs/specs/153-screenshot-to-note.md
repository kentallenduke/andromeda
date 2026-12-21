# 153 Save a screenshot to a note

User request 2026-12-20 (the user lifted the v58 feature freeze for this one feature, "a legitimate gap"): the screenshot
shelf gets a button that saves the screenshot as a note, so a picture can live in Notes. Glint's Save to note saves read
text only (spec 139). Nothing else about notes changes: no note app, no pasting or dragging images into notes, and no new
way to delete a note.

## Shelf button
- `features/screenCaptureShelf.js`: a fourth icon-only chip in the action pill, order **Share → Edit → Save to note → Delete**
  (Copy and Swoop Share replaced Share on 2026-12-21, spec 36).
  Icon `andromeda-quick-note-symbolic` (the Glint note chip's icon), accessible name and tooltip **"Save to note"**, built with
  the same `action()` helper as the other chips, so size, focus ring, scroll and Large Text behave the same.
- Shown only in the unlocked user session (`isUserSession(Main.sessionMode) && !Main.sessionMode.isLocked`); elsewhere the
  pill keeps its three chips.
- Click runs through `_run()` like Edit and Delete, so it waits for the saved file and does nothing once the shelf is gone.
- Success: the shelf dismisses (as after Delete) and `showCaptureSnackbar` shows **"Saved to a note"** with **Undo**, which
  deletes the note and its image. Failure: **"Couldn't save to a note"**, no action button, and the shelf stays.

## Storing the picture
- Copy the saved screenshot to `${GLib.get_user_data_dir()}/andromeda/notes/<GLib.uuid_string_random()>.png`
  (`make_directory_with_parents` first, ignoring EXISTS; `copy_async` with `NONE` flags, never overwrite). The note keeps
  working after the user moves, renames or trashes the original screenshot.
- Then, in the same callback, create the note through the shared store (`desktopStore(undefined, {...})`, the same call and
  options as `features/magicPointer.js` `_saveActionNote`, then `await store.load()`): title **"Screenshot"**, empty text,
  `image: '<uuid>.png'`. If anything after the copy fails, delete the copied file and show the failure snackbar.
- `lib/notesModel.js`: notes gain `image`, a file name matching `/^[0-9a-f-]{36}\.png$/`, else `''`. `create()` accepts it;
  loading keeps it; `update()` never changes it. `desktopStore.js` saves it with the rest of the note (it already writes
  `notes.notes`).
- `DesktopStore.deleteNote(id)` deletes the note's image file (`delete_async`, errors ignored) after removing the note.
- Orphans: once per store, after its first successful `load()`, list `andromeda/notes/` and delete `*.png` files that no note
  names. This cleans up after a crash between copy and save. Never touch other files there.

## Showing it
Image loading uses `loadImage()` (`lib/widgets/imageLoader.js`) with a 768 px decode at `Math.ceil(scale_factor)`, as the
Photos widget does. Sizes set from JS are multiplied by `scale_factor` and rounded.
- **Note widget** (`kind: 'note'`, `lib/widgets/noteViews.js`, the card with `this._body`): when the note has an image, it sits
  between the header and the body, full content width, aspect kept (`RESIZE_ASPECT`), centered, at most half the card's
  content height, corners rounded **12 dp** (`RoundedBoxClip`, as in `photos.js`). The body keeps the rest of the height and
  works as today. Click or Enter on the image opens the PNG in the default image viewer
  (`Gio.AppInfo.launch_default_for_uri_async`, `global.create_app_launch_context(0, -1)`); accessible name "Open screenshot".
  The image is a focusable `St.Button`, reachable with Tab.
- **Notes list** (`kind: 'note-collection'`): the row shows the title, then the image as a strip **96 dp** tall, full row
  width, cropped to fill (cover, centered), corners **12 dp**; then the excerpt, hidden when the text is empty. Clicking the
  row opens the note as today.
- Elsewhere (Quick Settings note, Quick capture find, Glint) an image note shows only its title and text.
- A missing or unreadable image file shows no image and no error; the note still opens.

## Teardown and modes
The chip, its snackbar and image actors go with the shelf and widgets as they do today. Pending copies use the shelf's
cancellable. No GLib source outlives `disable()`.

## Checks
- Unit (`tools/notes-model-test.js` or the existing notes model test): `image` survives load and create, a bad name loads as
  `''`, `update()` can't change it, `text()` of an image note is `''`. A pure helper for the orphan list (names on disk minus
  names in notes, `.png` only) has its own cases.
- Probe (new step in the screen capture probe, add it to `tools/probe/coverage.json`): the pill holds four chips in the order
  above; Save to note in the probe's own store creates one note titled "Screenshot" whose image file exists; Undo removes
  the note and the file; the note widget and Notes list show the image with no clipping at scale 1, 1.667 and 2 and with
  Large Text (screenshots in `PROBE_MODE=shots`).
- By hand after a logout: take a screenshot, Save to note, see it in the Notes widget, open it in the viewer.

## Known limits
- Notes have no delete button today, so a screenshot note stays until Undo; its image is then removed with it.
- One image per note, and only from the screenshot shelf.
- Saving over a fullscreen window hides the Undo snackbar while its timer runs (spec 24 guard); the note then stays.
- If desktop.json can't be written during Undo (disk full), the note is gone until the next login and its image stays.
- A desktop.json that parses but has a malformed item after a note widget fails the load part-way; any later desktop change
  (not only Save to note) can then write the partial layout without the notes. This write path predates spec 153.
- After a failed load, Save to note keeps failing until the Shell restarts, even if desktop.json is repaired (the store
  caches its first load).
- After editing the note and leaving with Escape, Tab starts outside the card, so it skips Open screenshot until the card
  is focused again.
