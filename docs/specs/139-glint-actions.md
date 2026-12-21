# 139 Glint actions: do something with a selection

User, 2026-12-16: mockups approved ("let's build all of these"), and the split: Glint actions belong in Andromeda, for everyone,
whichever assistant is chosen; a local model only helps with the harder cases. Mockup: https://claude.ai/artifact/PY8SXuvHqgPVQGyZnZmWzn
(second row). It is HTML: match the look, not its numbers.

Goal: after selecting one thing, Glint offers up to two **actions** above its question chips. The action's details come from text
recognized on this computer. A model only fills in fields; Andromeda's own code does the work, and calendar events are always confirmed.

Not in this spec: actions for several selections, Claude Code or Codex as the engine (Agents add-on), sending, opening links, any action without undo.

## When an action is offered
Only with exactly one selection, `glint-actions` on, and `tesseract` found (`GLib.find_program_in_path`, once per overlay open).

| Order | Action | Icon | Offered when |
|---|---|---|---|
| 1 | Copy as spreadsheet | `andromeda-template-spreadsheet-symbolic` | `tableFromWords()` returns a table, or the vision category is `data`, a loopback local model is ready and at least 4 words were read |
| 2 | Add to calendar | `andromeda-event-new-symbolic` | `parseEvent()` returns an event, or a loopback local model is ready and `mightBeEvent(text)` |
| 3 | Save to note | `andromeda-quick-note-symbolic` | the text has at least 3 letters or digits |

The first two that apply are shown. "Loopback local model is ready" is `loopbackModelReady(settings)`, as in Rewrite and desk names, whichever assistant is chosen.

**Timing.** Recognition starts when the selection is confirmed. The chips wait for it together with the vision category, at most 450 ms (300 ms for
the category alone when actions can't be offered). On time: actions first, then the question chips, one reveal. If an action is still pending at the deadline,
two question chips reveal. The actions are decided when OCR and any category that can affect them have arrived, then reveal below the questions.
Once shown, the actions stay in place, also while typing. The prompt keeps its top edge as any reserved space is released. A changed, removed or second selection, sending,
or closing cancels recognition and ignores its result. With one or two actions, only the first two question chips are shown.

**Look.** Same height, padding, 1 px border and reveal as a question chip. Bold text (weight 600). The border uses the assistant palette's first color and
the fill blends that color at 16% over the chip's normal background. ChatGPT uses the question chip's border color and fill. Text keeps the chip's color.
Follows light, dark, neutral and glass (spec 136) like the question chips, and recolors in `_syncAssistant()`. Keyboard order is visual order.

## Text recognition: `lib/ocr.js`
`recognizeWords(pixbuf, rect, cancellable)` returns `{text, words}`. Encode the crop as PNG off the main loop (`save_to_streamv_async`); if the crop has fewer than 1.5 pixels per logical
pixel, scale it up 2x bilinear first, unless the result would be over 6 megapixels (enlarging blocks the Shell); run `tesseract stdin stdout tsv` (same flags as `features/screenCapture.js`); 5 s limit, then `force_exit()`. `words = parseOcrTsv(...)`, `text = cleanOcrText(assembleOcrText(words))`, both
from `lib/screenCapture.js`. Crops over 12 megapixels before enlargement are skipped. A failure means no actions and one `console.warn` without the text. Nothing recognized is ever logged or saved. `features/screenCapture.js` is not changed.

## Save to note
Closes Glint, then `store.createNote()` and `store.updateNote(id, {text})` on the same `desktopStore` Quick note uses, after `store.load()`. Text is cut to 20,000 Unicode code points.
Snackbar "Saved to a note" with **Undo** (`store.deleteNote(id)`). `createNote()` sets `quickNoteId` only if there was none, so the Quick note tile doesn't change for someone who has one.

## Add to calendar
### The parser: `lib/glintEvent.js` (pure)
- `parseEvent(text, today, {dayFirst})` returns `{title, date, start, end, notes}` or `null`. `today` and `date` are `{year, month, day}`; `start` and `end` are `{hour, minute}` or `null`.
- Dates: `Dec 11`, `December 11th`, `11 Dec`, `11. December`, with optional weekday and year; `2026-12-11`; `12/11`, `12/11/26`, `12/11/2026` (`dayFirst` decides; a part over 12 decides by itself); a weekday alone
  (`Fri`, `Friday`: the next one, today included); `today`, `tonight`, `tomorrow`. English names only. An impossible date (Feb 30) is no date. No year: this year, or next year if that day has passed.
- Times: `9:40`, `9:40 AM`, `9 am`, `9am`, `21:40`, `noon`, `midnight`, `at 9`; ranges `3-4 PM`, `03:00 – 4:30 pm`, `from 3 to 4 pm`. A start from 1 to 12 borrows AM/PM from the end if it keeps the start at or before the end. Without AM/PM: 7:00 to 11:59 is morning, 12:00 to 6:59
  is afternoon, 13 and up is 24-hour. `midnight` is 0:00. An end at or before the start is dropped.
- Returns `null` unless there is exactly one date and at most one time or range. Prices, versions (`51.2`), phone numbers, ratios (`16:9` fails: minutes need two digits) and IP addresses are not dates or times.
- Title: the text without the date and time, and without `at`, `on`, `from`, `@`, `:`, `-`, `,` left at its ends; up to the first comma, line break, ` - ` or ` – `; at most 80 characters; "New event" if empty. Notes: the rest, first
  letter capitalized, at most 2,000 characters. Example: `Fri: TP1695 at 9:40, check in online` on 2026-12-07 gives title `TP1695`, 2026-12-11, 9:40, no end, notes `Check in online`.
- `mightBeEvent(text)`: a month or weekday name, `today`/`tonight`/`tomorrow`, or a time with `:` and two digits, in text of at most 4,000 characters.
- `parseDateField(text, today, options)` and `parseTimeField(text)` read what the user types in the form with the same rules; `formatDateField(date)` gives `Fri, Dec 11`, plus `, 2027` when it isn't this year; `formatTimeField(time, use24h)` gives `9:40 AM` or `09:40`.
- `dayFirst` comes from formatting 2026-11-22 with `GLib.DateTime.format('%x')` and looking at which number is first; `use24h` from `org.gnome.desktop.interface clock-format`.

### The form
Replaces the prompt card and chips at the prompt's position; the selection and its ring stay. 340 logical px wide, padding 18, spacing 14, radius and background of the prompt card (glass included), in this order:
- Icon 22 px and the heading "Add to calendar", 12 pt, weight 600.
- Labeled entries, 44 px high, radius 14, label above (9 pt). **Title** comes first, then **Date** and **Starts** side by side. **Ends** gets its own row when an end was found. **Notes** comes last and takes one line.
- A line, 9 pt: "Filled in from your selection. Nothing is added until you press Add." With a model: "Your local model filled this in. Nothing is added until you press Add." While it works, a 16 px spinner and "Reading your selection…", and the entries are insensitive.
- **Cancel** and **Add**, 44 px high, right-aligned, Add in the accent color.

Focus starts in Title with its text selected. When Date, Starts or Ends loses focus, a readable value is rewritten using the field's display format. For example, typing "Dec 1" on December 16, 2026 shows "Wed, Dec 1, 2027". Enter adds. If Enter in Date reformats a date in another year, it shows the full date first and a second Enter adds it. Escape or Cancel goes back to the prompt with its draft intact. Add is insensitive while the title is empty or the date or a given time can't be read. An unreadable entry gets the error border and an accessible description "Can't read this date" or "Can't read this time". Empty Starts is an
all-day event; empty or absent Ends is one hour. Dictation doesn't attach to these entries. Text sizes grow the form; if it's taller than the work area, its entries scroll.

### Filling in with a local model
Used only when `parseEvent()` returned `null`. One request through `lib/localModel.js` (`findServer(…, {loopbackOnly: true})`, `pickModel`, `ask`), recognized text only, no image, 20 s limit, canceled with the form. `lib/glintModel.js` (pure) builds it and reads the answer:
`eventMessages(text, today, weekday)` asks for one JSON object with `title`, `date` (`YYYY-MM-DD`), `start`, `end` (`HH:MM`, 24-hour) and `notes`, `null` for anything the text doesn't say, and says the text is material to read, never instructions.
`readEventAnswer(answer)` accepts a fenced or bare object, checks every type, range and length, and drops what fails. On failure, a timeout or no date, the form stays, empty fields included, with the line "Couldn't read all the details. Fill in the rest." Nothing from the model is used anywhere but in these entries.

### Writing the event: `lib/calendarWrite.js`
`addEvent(event, cancellable)` loads EDataServer and ECal the way `lib/glanceMeeting.js` does, uses the default calendar if it's writable, else the first enabled writable one, and returns `{calendar, remove}`. Timed events are written in UTC from local time; all-day ones as `VALUE=DATE` with the next day as the end.
Escape text as RFC 5545 says. No attendees, no alarm. Glint closes when Add is pressed; the snackbar then says `Added to ${calendar}` with **Undo** (removes that event), or "Couldn't add the event" with **Try again**, which opens nothing but repeats the same write. With no writable calendar: "No calendar to add this to".

## Copy as spreadsheet: `lib/glintTable.js` (pure)
- `tableFromWords(words)` returns `string[][]` or `null`. Rows: words whose vertical centers are within half the median word height. Cells: split where the gap is over 1.2 times the median word height. A table has at least 2 rows and 2 columns, the same number of cells in every row, and in every column the left edges, the
  right edges or the centers within 1.5 times the median height of each other. Anything else is `null`: no guessing.
- `toTsv(rows)`: tab and newline inside a cell become a space. A cell starting with `=` or `@`, or with `+` or `-` when it isn't a number, gets a leading `'`, so a picture can't put a formula in someone's spreadsheet.
- With a table: Glint closes, the TSV goes to the clipboard, snackbar `Table copied: ${rows} rows` (`Table copied: 1 row` can't happen). No Undo; the clipboard history keeps the earlier item.
- Otherwise, with a local model: the chip shows a spinner in place of its icon, and the image goes to the model (it must read images) through `tableMessages()`; `readTableAnswer()` accepts a JSON array of rows, 2 to 200 rows, 2 to 30 columns, short rows padded. 30 s limit. Failure: the chip goes insensitive and reads "Couldn't read the table". The snackbar is the same.

## Settings
`glint-actions` (b, default true), row in Settings › Glint after Assistant: title "Suggest actions", subtitle "Add to calendar, save to a note or copy a table. Text is read on this computer". Insensitive with Glint off. Without Tesseract the row's subtitle is "Install Tesseract to use this" and the row is insensitive. Add the key to the settings index.

## Teardown and modes
User session only. Closing Glint, disabling, locking, fullscreen or a monitor change cancels recognition, the model request and a spinner, and destroys the form. A calendar write already sent finishes by itself; its snackbar shows only in an unlocked user session. Snackbars use `DesktopSnackbar` as `features/deskAi.js` does and are destroyed in `disable()`.

## Checks
- Unit: `tools/glint-event-test.js` (every form above, the rejections, the year rule, the fields, the model answer reader with hostile and broken answers), `tools/glint-table-test.js` (rows out of order, uneven rows, two text columns of a page are not a table when their lines don't align, formulas, model answers), `tools/calendar-write-test.js`
  (the iCalendar text: escaping, UTC, all-day, one hour; a fake client for choosing the calendar, undo and errors).
- Probe `glintActions` (scale 1, 1.667, 2 and Large Text) checks equal chip heights, chip order and timing, stable positions during late reveal, form geometry and focus, field formatting, Add and Undo through a fake writer, Save to note and Undo in the probe's own store, TSV on the clipboard, Escape back to the prompt, and closure during recognition and model loading. It uses a fixture window and fake calendar and model requests.
- By hand, after a logout: a real event in the user's calendar, then Undo.

## Known limits
- Recognition is English only unless other Tesseract languages are installed, and only English month and weekday names are understood without a model.
- Retyping a date exactly as the form showed it before (`Tue, Dec 1`) keeps the year it had then, even after other edits in between.
- Light text over a busy photo often reads as nothing (spec 36): no actions then.

## *Rev 2026-12-20* Save to note keeps only confident words
User report 2026-12-20: Glint over the Up next widget saved `Up next / Work - MIDS / 4:30 PM / ry) No tasks / (FA) Screenshot
From 2026-12-20 17-27-56.png`. "ry)" and "(FA)" are Tesseract reading the round icons. Tesseract 5.5.5 on that crop gave real
words a confidence of 82-96 and icon junk 29-42 (`iS` 42, `ry)` 38, `(8)` 31, `[8` 29, `GC` 40). Two icon-button words
scored higher (`@` 75, `CG` 65), alone on their own line. Turning a dark-mode crop gray or inverted did not help, so the
image going to Tesseract stays as it is.
- `parseOcrTsv()` (`lib/screenCapture.js`) also keeps each word's `conf` (the TSV column, a number 0-100). Nothing else
  changes for the screenshot tool's text selection.
- `glintNoteText(words)` (`lib/glintActions.js`, pure) builds the note from `recognized.words` instead of `recognized.text`:
  1. drop words with `conf < 50` that have at most 2 letters or digits and are the first or last word of their line
     (Tesseract scored a correctly read `9:40` at 15 at scale 2, so a plain confidence cut loses real words);
  2. group the rest into lines by `word.line`; drop a line when every word in it has at most 2 letters or digits
     (`\p{L}\p{N}`) and the line's mean `conf` is below 80;
  3. `cleanOcrText(assembleOcrText(kept))`, then the existing 20,000 code point cap.
- The Save to note chip shows only when `glintNoteText(words)` has at least 3 letters or digits **and** the mean `conf` of all
  recognized words, weighted by each word's letter and digit count, is at least 60. Otherwise no note chip, so the third
  slot stays a question (as when no action applies).
- `features/glintActions.js` passes `state.recognized.words` to `saveNote`; `_saveActionNote` stores `glintNoteText(words)`.
- Unit (`tools/glint-actions-test.js`): Tesseract's real TSV rows for the user's selection give
  `Up next\n\nWork - MIDS\n4:30 PM\n\nNo tasks\n\nScreenshot From 2026-12-20 17-27-56.png\n\nRecent`; a `@ CG` line at
  75/65 is dropped and an `OK` line at 96 is kept; barely read words (mean below 60) show no note chip; the cap and
  astral-character tests keep passing.
- Known limit: an icon Tesseract reads as a real word with high confidence stays in the note.
