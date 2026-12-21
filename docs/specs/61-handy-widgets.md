# 61 Handy widgets

User, 2026-11-14: "Lets do Now Playing, Quick toggles, Search bar, Recent files, screenshot shelf,
clipboard, volume mixer, calculator, sunrise and sunset, moon phase, countdown, and network monitor".

## Rev 3 (2026-11-14): user review of the Rev 2 demo

1. **Remove the Calculator widget.** Delete `lib/widgets/calculator.js`, `lib/widgets/calcModel.js`,
   `lib/widgets/toolCard.js` (only Calculator still uses it) and `tools/calculator-test.js`. Drop the `calculator`
   registry entry; the picker's "Tools" group goes with it, since Calculator was its last widget. Also remove its
   stylesheet rules, its kind in the accessible-name list in `features/desktop.js`, and every mention in the README,
   `docs/specs/README.md` and `tools/widgets-test.js` (registry count, fallback icons, picker rows). A saved
   `calculator` item becomes the standard missing-widget placeholder, like Search bar and Countdown did in Rev 1.
   Quick Insert's own math (`features/quickInsert.js`) is separate and stays.
2. **Two-finger swipes move Now Playing between players**, like the Quick Settings media carousel
   (`MediaCarousel.vfunc_captured_event` in `features/media.js`):
   - When two or more players are open, a touchpad scroll on either axis over the widget follows the fingers.
     Right or down (with natural scrolling, fingers moving left or up) moves toward the next player in the dots
     order. The axis locks to the larger component of the first event.
   - It is captured on the widget, so the seek slider and the buttons don't swallow it. A plain click or drag still
     reaches them.
   - While the fingers move, the current player's page (cover and text column at 4 wide; cover and scrim at 2 wide)
     moves with them along the locked axis. One unit of scroll moves the page 10 px, scaled by `widgetScale()`. The
     page fades toward 0.4 opacity by one page of travel. The ends rubber-band, using the carousel's
     `rubberBandPosition`.
   - On release (the scroll-finish flag, or a 150 ms gap), use the carousel's `scrollVelocity` and
     `projectPosition` to pick the player, moving at most one away. Either slide back, or slide the old page out
     while the new player's page slides in from the opposite edge. That takes 150-300 ms with the carousel's
     decelerate curve. With animations off (`mediaAnimationsEnabled()` false), switch at once.
   - A wheel moves one player per notch. Only the smooth copy of each scroll event counts, and the discrete copy is
     stopped, as in the carousel.
   - The chosen player becomes `this._chosen`, so the dots, the controls and the accessible name follow it.
   - With zero or one player, or in the picker preview, scroll events propagate and nothing moves.
   - Export the pure helpers from `features/media.js` (`rubberBandPosition`, `scrollVelocity`, `projectPosition`,
     `mediaAnimationsEnabled`, plus the curve) and reuse them; don't copy them.
   - No new timers beyond the 150 ms end-of-gesture timeout, which is cleared on destroy. Don't restyle from
     allocation: the offset is applied with `translation_x`/`translation_y` and opacity from the event handler.

## Rev 2 (2026-11-14): fixes from the Rev 1 nested check

1. **Quick toggles use both rows when 2 cells tall.** Rev 1 filled row 1 first, so with four toggles at 4×2 the
   second row stayed empty and it still looked like one row. At 2 cells tall with two or more toggles, split them
   **evenly** over two rows (the top row gets `ceil(n / 2)`), each row centered, the circles in both rows on the same
   column positions. Titles under the circles when each row has at least 72 dp; otherwise circles only. "More" still
   takes the last slot when the chosen toggles don't fit in two rows.
2. **Chooser polish.** Remove the dark pill backgrounds behind the checkboxes (a checkbox sits directly on the row).
   List only toggles that are visible in Quick Settings right now. A chosen toggle that isn't available right now
   stays in the list, dimmed, with a "Not available right now" second line, so it can be unchecked.
3. **Screenshots fill the width.** At 2 cells tall the tile count is `max(1, round(width / (height × 1.6)))`, and the
   tiles share the full content width equally (cropped to fill, so they may be a little wider or narrower than 16:10).
   The "+N" chip sits in the **bottom-right corner** of the last tile (8 dp inset, small rounded chip), never in
   the middle. Remove the small dots under the tiles.
4. **Now Playing at 4×2 and larger.** The text column starts right after the cover with the same 16 dp gap and is
   left-aligned: app line (14 dp icon + name), title (16 sp, medium, up to two lines), artist (14 sp, one line).
   The progress bar spans the **full width** of the text column, with the elapsed time under its left end and the
   length under its right end. The previous · play/pause · next buttons sit centered under it. **No cover:** a
   primary-container plate the same size and corner radius as the cover, with the player's **app icon** (Firefox,
   Brave, the test player's icon), not a bare music note. The 2×2 "nothing playing" state keeps its centered note.
5. **Clipboard link rows** use `insert-link-symbolic` (fall back to `text-html-symbolic` when the theme lacks it),
   not the current filter-like glyph.

## Rev 1 (2026-11-14): user review in the nested shell

User, after trying all eleven: "the chooser is really unpolished and not aligned. Also, for those toggles, only one row
appears, there should be a maximum of two rows. Remove search widget. Remove countdown. Test Now playing. Screenshots
should be bigger in the card. Check the titles of the widgets, they're up too high." and, on a tall narrow Moon phase:
"the moon phase is illegible when resized to this size".

1. **Search bar and Countdown are removed.** Delete `lib/widgets/searchBar.js`, `lib/widgets/countdown.js`,
   `lib/widgets/countdownModel.js`, their registry entries, the "Edit countdown…" item-menu entry, the `openSearch`
   context callback, their CSS and dynamic-color rules, and their tests. The **Search** picker group goes away; the
   **Tools** group keeps only Calculator. A saved desktop item of either kind falls back to the existing missing-widget
   path (no crash, removable). Keep `lib/widgets/toolCard.js` only if Calculator still uses it.
2. **Quick toggles: up to two rows.** Spans become default [4, 1], min [2, 1], max [8, 2] (unchanged), but at 2 cells
   tall the toggles wrap into **two rows** of circles, filling row 1 first. Each row fits
   `floor(width / (48 dp + gap))` circles. Titles under the circles show only when a row has room for them (at least
   72 dp per row); otherwise circles only. At 1 cell tall it stays one row. "More" takes the last slot only when the
   chosen toggles don't fit in the rows available.
3. **Quick toggles chooser, redesigned.** Today it lists raw ids ("wired", "nm-bluetooth", "vpn", "mobile"), the
   checkbox sits above its label instead of beside it, the list is a scroll card inside a card, and the last row is
   cut off. New rules:
   - List only toggles that exist in this session's Quick Settings, with their **real title** (the stock toggle's
     `title`, for example "Wired", "VPN", "Mobile Broadband"; if a toggle has no title, use a fixed English name per
     id, never the id), and their **icon** at 20 dp.
   - Each row is one 48 dp line: icon, title (left aligned, vertically centered), and the checkbox at the end,
     all on one center line. The whole row toggles on click. 16 dp side inset, no nested card.
   - Title "Choose toggles", a one-line hint "Up to N fit at this size", then the list; the list scrolls inside the
     dialog only when it's taller than the screen allows. Cancel and Save are aligned to the end at the bottom.
   - Match the look and spacing of the project's other widget dialogs (for example the contact chooser, spec 32
     Rev 29, and `PathDialog` in `lib/widgets/localWidget.js`); reuse their classes rather than new one-off styles.
4. **Screenshots are bigger.** Thumbnails fill the card instead of sitting as small squares in a corner. Tiles are
   **16:10** (captures are landscape), cropped to fill (cover), rounded 12 dp, 8 dp gaps. At 2 cells tall: one row
   whose tile height is the whole content height under the title; as many tiles as fit across, the newest first, and
   at 2×2 the newest capture alone fills the content area. At 3 or more cells tall: two rows, each half the content
   height. A "+N" chip on the last tile when more captures exist than fit.
5. **Titles sit too high.** Card titles ("Calculator", "Clipboard", "Screenshots", "Network", the mixer's rows) hug the
   top edge. Every spec 61 widget with a title uses the same header inset and height as the existing local cards
   (`LocalCard`, the Files and Notes widgets): compare against them in code and give identical top and side padding;
   don't invent new values.
6. **Moon and Sun stay legible at every size.** At narrow or tall sizes (for example 1 wide by 2 tall) the text shrank
   to unreadable 7 px. Rules: no text below 12 sp (scaled with `widgetScale()`); lay out the content as one centered
   group (not spread over the card's height); when a line doesn't fit at 12 sp, **drop it** in this order: the next
   full moon date, then the illuminated percent, then the phase name (Moon); tomorrow's change, then day length, then
   the times (Sun). The disc or arc grows to use the space that's left, up to the card's width. Moon spans become
   min [1, 1], max [2, 2] as before, but check every allowed span, including the 1×2 and 2×1 shapes.
7. **Now Playing gets a real test.** Add `tools/fake-mpris.js` (GJS, run with `gjs -m`): it owns
   `org.mpris.MediaPlayer2.andromeda_test` on the session bus and implements `org.mpris.MediaPlayer2` (Identity
   "Test player", CanRaise false) and `org.mpris.MediaPlayer2.Player` (PlaybackStatus, Metadata with title, artist,
   `mpris:length`, `mpris:trackid` and an `mpris:artUrl` pointing at a generated PNG, Position, CanGoNext,
   CanGoPrevious, CanPlay, CanPause, CanSeek, PlayPause, Play, Pause, Next, Previous, SetPosition, the Seeked signal and
   PropertiesChanged). Three sample tracks of 3:00, 4:00 and 2:30; Next and Previous cycle through them; position
   advances with real time while playing. It's a test tool; no timer is needed in it beyond what a clock read gives
   (compute Position from the play start time on each read).

8. **Now Playing works with web browsers** (user, same review: "Also make Now playing work with web browsers").
   Chromium-family browsers (Chrome, Chromium, Brave, Vivaldi, Edge) and Firefox-family browsers publish one MPRIS
   player per playing tab (`org.mpris.MediaPlayer2.chromium.instanceNNNN`, `…firefox.instance_…`), often with no
   `DesktopEntry`, an `Identity` like "Brave" or "Mozilla Firefox", art as a short-lived `file:///tmp/…` file
   (Chromium) or an `https://` URL, and sometimes no `Position` or `CanSeek`. The Quick Settings media card already
   handles all of this in `features/media.js` `MediaController` (shared through `acquireMediaController()` /
   `releaseMediaController()`): `playerApp()` for the browser app and icon, `raise()` that focuses the browser
   window by PID and uses Chromium's tab search to bring a background tab forward, `acquireArt()` /
   `releaseArt()` for art that outlives Chromium's temp file, `dismiss()`, and its player choice.
   - **Now Playing uses that shared controller** instead of its own MPRIS discovery: drop the widget's private
     `MprisSource` use in `lib/widgets/mediaState.js` (or reduce mediaState.js to the widget's view state on top
     of the controller). The widget and the Quick Settings card then always agree on which players exist. Export
     what the widget needs from `features/media.js` (for example `playerApp`, `formatTime`, the art helpers); don't
     copy them.
   - The app line shows the **browser's** name and icon ("Brave", "Firefox"), and the title is the tab's media title.
   - Clicking the cover or text calls the controller's `raise()`, so the right browser window and tab come forward.
   - Several tabs playing show as several players (the dots at 4×2+), named by browser plus title.
   - When a browser reports no length or position, hide the progress bar and times instead of showing 0:00; when
     it can't seek, the bar is display-only.
   - Remote `https://` art loads through the same path the Quick Settings card uses (never GdkPixbuf on the main
     thread).
   - Test: extend `tools/fake-mpris.js` with `--browser chromium|firefox`, which takes a bus name and Identity like
     those browsers, sets no DesktopEntry, uses an `https://` or deleted-after-load `file:///tmp` art URL, and (for
     firefox) omits Position. Unit-test the widget against both shapes.

**Recent files is not in this spec:** it already exists (`recent-files` in the Files group, spec 32 Rev 10).

Eleven new desktop widgets in six parts. **Build one part per commit, in order A → F**, as
`61-<letter>: <summary>`. Each part registers its widgets in `lib/desktopWidgets.js` and the picker; every
part works without the parts after it.

| Part | Widgets (kind) | Picker group (`app`) |
|---|---|---|
| A | Now Playing (`now-playing`), Volume mixer (`volume-mixer`) | Media |
| B | Quick toggles (`quick-toggles`), Search bar (`search-bar`) | Quick settings, Search |
| C | Screenshots (`screenshots`), Clipboard (`clipboard`) | Screenshots, Clipboard |
| D | Calculator (`calculator`), Countdown (`countdown`) | Tools |
| E | Sunrise and sunset (`sun`), Moon phase (`moon`) | Sky |
| F | Network monitor (`network-monitor`) | System (next to System monitor) |

## Rules for every widget in this spec

- **Look:** match the existing local widgets (`lib/widgets/localWidget.js` `LocalCard`, `systemDrawing.js` ink
  helpers, the `andromeda-widget` / `andromeda-widget-local` classes): Material role colors from
  `features/dynamicColor.js` only, no hard-coded hex, correct in dark and light. Text and
  icons scale with `widgetScale()`, never fixed pixels. Rounded corners and padding come from the shared card.
- **Idle cost is zero (user rule: no polling).** Every widget updates from signals: D-Bus property
  changes, GObject `notify::`, Gio file monitors, or **one** timer scheduled for the next moment its text must
  change (for example the next minute or the next midnight), rescheduled after it fires. The only
  exceptions are the Now Playing progress bar and the Network monitor rates; both run **only while
  `watchOnScreen()` (`lib/widgets/onScreen.js`) reports the widget visible**, and stop as soon as it doesn't.
  Each section states its idle cost; keep to it.
- **Lifecycle:** each widget disconnects everything (`connectObject`/`disconnectObject`), removes its GLib
  sources and cancels its Gio cancellables in `destroy`. Shared sources (a mixer, a file monitor, a sampler)
  are reference-counted: created by the first widget that needs them, freed when the last one is gone.
- **Previews:** the widget picker builds previews with `context.preview`. A preview never touches live state
  (no clipboard contents, no real screenshots, no real network names, no D-Bus calls). It shows the
  sample data each section gives.
- **Clicks:** `opens` (first installed desktop id wins) is used only where a section names it. Buttons
  inside a widget consume their own clicks. Long-press drag, resize and the item menu keep working
  (spec 32 Revs 13, 17).
- **Accessibility:** every button has an accessible name, and every widget has an accessible name with its
  current value, as the System monitor does. Hidden, non-reactive containers get
  `add_accessible_state(Atk.StateType.HORIZONTAL)` (AGENTS.md).
- **Text entry:** editable entries stay `editable = false` until they have key focus (AGENTS.md CRITICAL rule).
- **Config:** per-widget settings go in `context.config` / `context.saveConfig()`, never in GSettings. No new
  schema keys, no prefs rows.
- **Sessions:** widgets live on the user desktop only. Nothing here runs on the lock or login screen.

## Part A: Media

### Now Playing (`lib/widgets/nowPlaying.js`, kind `now-playing`)

- Title "Now Playing", description "Control the music or video that's playing". Spans default [4, 2],
  min [2, 2], max [6, 3]. `keepAspect: false`.
- **Source:** the stock `MprisSource` (`resource:///org/gnome/shell/ui/mpris.js`), as `features/media.js`
  already imports it. Shown player: the one that's `Playing`; if several play, the most recently started; if
  none play, the most recently paused. Its `changed` signal drives every update.
- **2×2:** cover art fills the card (cropped to the card corners), with a bottom scrim (gradient strip, not a
  box-shadow) carrying the title (one line, ellipsized), the artist (one line), and a 40 dp round
  play/pause button at the bottom right.
- **4×2 and larger:** a square cover on the left at the card's height minus padding, and on the right the
  title (up to two lines), artist, the player app's name and icon (small, above the title), a progress bar
  with elapsed / length times when the player reports a length, and previous · play/pause · next buttons.
  Buttons the player can't do (`CanGoPrevious` false etc.) are drawn insensitive.
- **No cover:** a primary-container plate with the player app's icon centered.
- **Several players:** at 4×2 and up, small dots under the buttons, one per player; clicking a dot shows that
  player. The widget keeps showing a player the user chose until it closes.
- **Nothing playing:** "Nothing playing" with a music note icon, and a "Play music" button that launches the
  first installed of Music (`org.gnome.Music.desktop`), Rhythmbox, Lollypop, Amberol; no button if none.
- **Click on the cover or text:** raises the player (`MediaPlayer2.Raise` when `CanRaise`, else activate its
  app).
- **Progress:** read `Position` once when the track or playback state changes and on `Seeked`, then
  extrapolate locally. While playing **and** on screen, update the bar and elapsed time once a second
  (`GLib.timeout_add_seconds(1)`); stop the timer when paused, stopped, hidden or covered. No D-Bus call
  per tick. Clicking or dragging the bar seeks (`SetPosition`) when `CanSeek`.
- **Idle cost:** nothing while paused or covered.
- **Preview:** a sample track ("Sample song", "Sample artist"), no cover (the app-icon plate), 1:12 of 3:40,
  paused.
- Accessible name: "Now Playing, Sample song by Sample artist, paused".

### Volume mixer (`lib/widgets/volumeMixer.js`, kind `volume-mixer`)

- Title "Volume mixer", description "Output volume and each app's volume". Spans default [4, 2], min [2, 2],
  max [4, 4].
- **Source:** `Volume.getMixerControl()` (`resource:///org/gnome/shell/ui/status/volume.js`), signals
  `default-sink-changed`, `stream-added`, `stream-removed`, and each stream's `notify::volume` /
  `notify::is-muted`. Reuse the sink-input filter from `features/qsDetails.js` (around line 2050, the per-app
  rows in the Sound details page): **move it into a small shared function** in `lib/audioDevice.js` and
  call it from both places, so they never disagree about which streams are apps. Event sounds and the
  shell's own streams stay hidden there too.
- **Rows:** the first row is the output device (its icon from `lib/audioIcons.js`, the name from
  `audioDeviceName()`) with the main volume slider. Then one row per app stream: app icon, app name, slider,
  mute button. Use the stock `Slider` (`resource:///org/gnome/shell/ui/slider.js`) styled like the Quick
  Settings sliders (`lib/slider.js`). Volume over 100% follows the `org.gnome.desktop.sound allow-volume-above-100-percent` setting,
  as the stock volume slider does.
- **2×2:** the output row plus as many app rows as fit with labels hidden (icon + slider only). Rows that
  don't fit are dropped from the bottom; a "+N" chip at the bottom right opens the Quick Settings Sound
  page.
- **No apps playing:** under the output row, "No apps are playing sound".
- **Idle cost:** none; Gvc signals only.
- **Preview:** "Speakers" at 60%, two sample app rows (Music 80%, Web 40%) with stock icons.
- Accessible names: each slider "<app> volume", each mute button "Mute <app>" / "Unmute <app>".

## Part B: Quick settings and search

### Quick toggles (`lib/widgets/quickToggles.js`, kind `quick-toggles`)

- Title "Quick toggles", description "Wi-Fi, Bluetooth, Do Not Disturb and more". Spans default [4, 1],
  min [2, 1], max [8, 2].
- **Source:** the live stock Quick Settings toggles. Find each toggle in
  `Main.panel.statusArea.quickSettings` by the constructor names in `lib/qsTiles.js` `TILE_IDS`, the way the
  QS edit mode finds them. Bind each widget button's checked state, icon and title to the stock toggle's
  `checked`, `icon-name`/`gicon` and `title` (`bind_property` or `notify::` handlers), and follow its
  `visible` (a Bluetooth toggle with no adapter is hidden in QS, so it's hidden here). A click calls the stock
  toggle's own click path (`toggle.emit('clicked', 0)`) so its logic runs unchanged. Never reimplement a
  toggle.
- **Default set:** Wi-Fi, Bluetooth, Do Not Disturb, Dark mode, Night Light, Power mode. Item menu entry
  **"Choose toggles…"** opens a checklist of every available tile id (in `TILE_IDS` order); the choice is
  saved in `config.tiles`. Unknown or unavailable ids are skipped, not shown as blanks.
- **Look:** each toggle is a 48 dp circle (primary when on, surface-container-high when off) with its icon;
  at 2 rows tall, the title under it (one line, ellipsized, 11 sp). Circles are spread evenly across the
  width; when they don't fit, the last ones are dropped and a "More" circle opens Quick Settings.
- **Idle cost:** none.
- **Preview:** six sample circles (Wi-Fi on, Bluetooth on, others off) with stock icons, not bound to anything.
- Accessible name per circle: "<title>, on" / "<title>, off".

### Search bar (`lib/widgets/searchBar.js`, kind `search-bar`)

- Title "Search bar", description "Search apps, files and the web". Spans default [4, 1], min [3, 1],
  max [8, 1].
- **Look:** a full-height pill (corner radius = half the height) in surface-container-high, a search
  icon at the start and "Search" placeholder text in on-surface-variant.
- **Click or Enter** opens the launcher's search with an empty query:
  `extension._features.get('app-drawer')?.openWithQuery('')`. Pass this as a `context.openSearch(text)`
  callback from `features/desktop.js` (next to the existing `searchFiles`), not by importing the drawer.
- **Typing:** when the pill has key focus (Tab), a printable key opens the search with that character as the
  query (`openSearch(char)`), so typing goes straight into the launcher. No St.Entry in the widget.
- **Idle cost:** none.
- Accessible name: "Search".

## Part C: Screenshots and clipboard

### Screenshots (`lib/widgets/screenshots.js`, kind `screenshots`)

- Title "Screenshots", description "Your latest screenshots and recordings". Spans default [4, 2],
  min [2, 2], max [8, 4].
- **Source:** the folders GNOME Shell saves to: `<Pictures>/Screenshots` and `<Videos>/Screencasts` (special
  user dirs plus the shell's translated folder names; read the name the shell uses from
  `Main.screenshotUI` / stock `screenshot.js` instead of hard-coding English). One shared
  `Gio.File.monitor_directory` per folder (reference-counted), coalesced into one async re-list.
  No timer.
- **Grid:** newest first, square thumbnails with 8 dp gaps, as many as fit (2×2 shows four). Recordings get a
  small play badge and their length when known. Thumbnails load through `St.TextureCache` or the existing
  `fileThumbnail()` helper (`lib/widgets/localWidget.js`), **never GdkPixbuf**: its async decodes still block the
  Shell main thread through glycin.
- **Click** a thumbnail: open it with its default app (`openUri`). **Item menu on a thumbnail:** Open, Copy
  (puts the image on the clipboard as `image/png` bytes plus the file URI, using `ignoreNextCopy` from
  `features/clipboard.js` only if the clipboard feature already does that for its own copies), Show in Files,
  Delete (moves to Trash, with the desktop's "Moved to Trash / Undo" snackbar if one is reachable from the
  widget context; otherwise no undo). Drag-out is out of scope for this part.
- **Empty:** "No screenshots yet" and a "Take a screenshot" button that opens the screenshot UI
  (`Main.screenshotUI.open()`).
- **Idle cost:** file monitors only.
- **Preview:** four plain primary-container tiles with an image icon, no files.

### Clipboard (`lib/widgets/clipboard.js`, kind `clipboard`)

- Title "Clipboard", description "Pinned and recent copies". Spans default [4, 2], min [2, 2], max [4, 4].
- **Source:** `getClipboardEntries()` from `features/clipboard.js` (`{pinned, recent}`). Add a small change
  API there: `watchClipboardEntries(callback) → id` / `unwatchClipboardEntries(id)`, called from the
  places that already change the list (add, pin, unpin, remove, clear). No timer.
- **Rows:** pinned first (with a pin icon), then recent. Text rows show up to two lines, ellipsized, with
  whitespace collapsed; image rows show a 40 dp thumbnail; file rows show the file icon and name. A row
  click copies that entry to the clipboard again the way the clipboard feature's own menu does (reuse its
  function; don't write a second copy path), then a short "Copied" snackbar (`desktopSnackbar`) if the
  context offers one.
- **Privacy:** while the screen is locked or the clipboard feature is off, show "Clipboard history is off"
  and keep no entry text in the actor tree. Entries the clipboard feature marks as sensitive (password
  managers, if it tracks that) are never shown.
- **Empty:** "Things you copy will show up here".
- **Idle cost:** none.
- **Preview:** three sample text rows ("Sample copied text", "https://example.com", "Meeting at 3 pm"), one
  pinned; never real clipboard contents.

## Part D: Tools

### Calculator (`lib/widgets/calculator.js` + pure `lib/widgets/calcModel.js`, kind `calculator`)

- Title "Calculator", description "Quick math and unit conversions". Spans default [4, 2], min [2, 1],
  max [4, 3].
- **Input:** one St.Entry (editable only while focused). The result shows under it as you type, in a large
  primary-colored label; nothing while the input is empty or invalid (no error text until Enter). **Enter**
  copies the result to the clipboard and adds the line to history; **Escape** clears.
- **Parser (`calcModel.js`, pure, no `eval`, no `Function`):** a recursive-descent parser for numbers
  (both `1,234.5` with thousands separators and `1234.5`), `+ - * / ^ %` (`%` as percent: `20% of 50`,
  `50 + 10%`), parentheses, unary minus, `sqrt`, `sin cos tan` in degrees, `ln`, `log`, `pi`, `e`, and
  implicit multiplication (`2pi`). Results are rounded to 10 significant digits and shown with thousands
  separators.
- **Units:** `<expr> <unit> in|to <unit>`. Length (mm, cm, m, km, in, ft, yd, mi), mass (g, kg, oz, lb),
  temperature (C, F, K; affine, not a ratio), volume (ml, l, tsp, tbsp, cup, fl oz, gal; US), speed
  (km/h, mph, m/s, knots), data (B, KB, MB, GB, TB decimal and KiB, MiB, GiB, TiB binary), time (s, min, h,
  day, week). Full names and plurals parse too (`5 miles in km`). No currency (it would need the network).
- **Sizes:** 2×1 shows the entry and result on one row; 4×2 and taller add the last three history lines
  (click one to put it back in the entry).
- **Idle cost:** none.
- **Preview:** `12 * 7` with result `84`.

### Countdown (`lib/widgets/countdown.js`, kind `countdown`)

- Title "Countdown", description "Days left until a date you choose". Spans default [2, 2], min [2, 1],
  max [4, 2].
- **Config:** `config.title` (default "My event") and `config.date` (local ISO date, optional time).
  A new countdown opens its editor right away. The editor (also from the item menu's "Edit countdown…")
  is inline in the card: a title entry and a date field, reusing the typed-entry pattern of
  `lib/widgets/timeEntry.js` (YYYY-MM-DD, with the month and day spelled out under it as feedback),
  optional time, Save / Cancel.
- **Display:** the big number of days (display-small), "days until" + title under it. Under a day: hours
  and minutes ("5 h 20 min until Trip"). On the day (no time set) or after the time passes: "Today" and the
  title, then from the next day "<N> days since <title>". Use calendar days in local time, so a date
  tomorrow is always "1 day" no matter the hour.
- **Updates:** one timer to the next moment the text changes: the next local midnight while it's a day or
  more away; the next minute while it's under a day. Also recompute on resume from suspend and on time zone
  change (watch `GLib.TimeZone` via the clock's existing mechanism in `lib/widgets/clockState.js`).
- **Idle cost:** one wake per day (or per minute in the last day).
- **Preview:** "12 days until My event".

## Part E: Sky

### Shared: location and astronomy (`lib/widgets/skyModel.js`, pure)

- **Location:** the Weather widget's location (`weatherClient()` in `lib/widgets/weather.js`, its
  `GWeather.Location` latitude/longitude). If there's none, the GWeather location for the system time zone's
  city. If neither exists, both widgets show "Set a location in Weather" and the click opens Weather.
- **Sun:** the NOAA solar position equations (declination, equation of time, hour angle with the
  −0.833° refraction-corrected horizon) for sunrise, sunset, solar noon and day length, in the location's
  time zone. Handle polar day ("Sun up all day") and polar night ("Sun down all day").
- **Moon:** phase from the mean synodic month (29.530588853 days) referenced to the new moon of
  2000-01-06 18:14 UTC, refined with the main periodic terms (Meeus, chapter 49) so the next new/full moon
  dates are within a few hours; illuminated fraction; phase name (New moon, Waxing crescent, First quarter,
  Waxing gibbous, Full moon, Waning gibbous, Last quarter, Waning crescent).
- Unit tests check against published values for a few places and dates (for example sunrise/sunset in
  New York on 2026-06-21 and 2026-12-21, Tromsø polar night, full moons in 2026), within 2 minutes for the
  sun and 6 hours for moon phases.

### Sunrise and sunset (`lib/widgets/sun.js`, kind `sun`)

- Title "Sunrise and sunset", description "Daylight times where you are". Spans default [2, 2], min [2, 1],
  max [4, 2].
- **2×2:** a half-ellipse arc (horizon line at its base) drawn with Cairo in one St.DrawingArea, the sun
  as a filled primary dot at its current position along the arc (below the horizon at night, dimmed);
  sunrise time at the left end and sunset time at the right; day length under ("13 h 41 min of daylight").
- **2×1:** just "↑ 6:12 AM · ↓ 7:53 PM" with a small sun icon. 4×2: the 2×2 layout plus the next day's
  change ("2 min shorter tomorrow").
- **Times** follow the clock's 12/24-hour setting (`clock-format`).
- **Updates:** a timer to the next of: the sun dot's next 1/100-of-arc step (about every 8 minutes in the day;
  none at night), sunrise, sunset, midnight. Recompute on location change, resume and time zone change.
- **Idle cost:** about eight wakes an hour by day, none at night except sunrise and midnight.
- **Preview:** sample times 6:12 AM / 7:53 PM, dot at 40%.

### Moon phase (`lib/widgets/moon.js`, kind `moon`)

- Title "Moon phase", description "Tonight's moon and the next full moon". Spans default [2, 2], min [1, 1],
  max [2, 2].
- **Drawing:** a disc in on-surface-variant at 20% for the dark part and the lit part in on-surface,
  the terminator drawn as a half-ellipse (Cairo), mirrored for the southern hemisphere.
- **2×2:** the disc, the phase name, the illuminated percent, and "Full moon <weekday, Mon D>" (or "New
  moon" when that's sooner). **1×1:** the disc only.
- **Updates:** once at local midnight and at the next exact quarter-phase moment, whichever comes first.
- **Idle cost:** about one wake a day.
- **Preview:** a waxing gibbous at 78%.

## Part F: Network monitor

### `lib/widgets/networkData.js` (pure readers + one shared sampler) and `lib/widgets/networkMonitor.js`, kind `network-monitor`

- Title "Network", description "Your connection and how fast data is moving". Picker group **System**, next to
  System monitor. Spans default [2, 2], min [2, 1], max [4, 2].
- **Connection (event-driven):** `NM.Client` (`gi://NM`, created with `new_async`), primary connection,
  its type (Wi-Fi, Ethernet, VPN on top, mobile), name (SSID for Wi-Fi), Wi-Fi signal strength from the
  active access point's `notify::strength`, and connectivity state ("No internet" when limited). Reuse the
  client the stock network indicator already holds if it is reachable (`Main.panel.statusArea.quickSettings
  ._network._client`); otherwise one shared client, freed with the last widget.
- **Rates (sampled, visible only):** download and upload bytes per second for the primary connection's
  device, read from `/sys/class/net/<iface>/statistics/{rx,tx}_bytes` with Gio async reads. One shared
  `GLib.timeout_add_seconds(2)` runs **only while at least one Network monitor is on screen**
  (`watchOnScreen`) and a connection is up, exactly like the System monitor's sampler (spec 49); one
  sample right away on becoming visible; "—" until the second sample. Keep the last 30 samples (60 s).
- **2×1:** the connection icon, name, and "↓ 2.4 MB/s ↑ 120 kB/s".
- **2×2:** the icon and name on top (Wi-Fi bars for strength), the two rates in a larger style, and the
  connectivity line ("Connected" / "No internet" / "Offline").
- **4×2:** the 2×2 content on the left and a 60 s sparkline on the right: download as a filled area at 20%
  primary with a 1.5 dp line, upload as a 1.5 dp tertiary line, drawn like the System monitor sparklines
  (`systemDrawing.js`).
- **Units:** decimal (kB/s, MB/s, GB/s), as GNOME's Resources and Settings show them; one decimal under 10.
- **Click** opens Settings → Wi-Fi or Network (`gnome-wifi-panel.desktop` / `gnome-network-panel.desktop`,
  matching the connection type).
- **Offline:** "Offline" with the network-offline icon; no sampling.
- **Idle cost:** none while hidden or covered; one 2 s async read pair while visible.
- **Preview:** "Home Wi-Fi", ↓ 2.4 MB/s ↑ 120 kB/s, flat sample sparkline.
- Accessible name: "Network, Home Wi-Fi, download 2.4 megabytes per second, upload 120 kilobytes per second".

## Tests

One test file per part, in the style of `tools/system-widgets-test.js` and `tools/toys-test.js` (fakes, no
Shell): `tools/media-widgets-test.js` (player choice order, progress extrapolation and its timer starting
only while playing and on screen, shared sink-input filter), `tools/quick-widgets-test.js` (toggle binding
and hidden toggles, config tiles with unknown ids, search key forwarding), `tools/capture-clip-widgets-test.js`
(newest-first listing, monitor coalescing, clipboard watch add/remove/pin, locked → no text in actors),
`tools/calculator-test.js` (precedence, percent, implicit multiplication, every unit family both ways,
temperatures, invalid input, no `eval`/`Function` in `calcModel.js`) and countdown day math across DST and
midnight, `tools/sky-test.js` (the reference values above, polar cases, southern-hemisphere mirroring,
next-wake scheduling), `tools/network-widgets-test.js` (rate math with counter resets, sampler starts and
stops with visibility and connection, unit formatting). Register each test wherever the other suites are
listed. Every part also passes `tools/lint.sh`, `tools/check-imports.py` and the existing
`tools/widgets-test.js`.

## Files

New: the `lib/widgets/*.js` files named above and the six test files. Edited: `lib/desktopWidgets.js` (the
registry entries), `features/desktop.js` (`openSearch` in the widget context; snackbar hook if it's
missing), `features/clipboard.js` (watch API), `lib/audioDevice.js` + `features/qsDetails.js` (shared sink
filter), `stylesheet.css` (or the widget stylesheet the other local widgets use) and the picker only
if a new group needs ordering. Item-menu entries ("Choose toggles…", "Edit countdown…") go next to
"Reset ball" and "Call fly home" in `features/desktop.js` (around line 2146).

## Rev 4 (2026-12-20): Volume mixer scrolls instead of "+N"

User: the "+1" chip is odd; use a scrollbar, and the rows should be closer.
- **Rows closer.** A full row (4 columns wide) is 64 dp: name line 20 dp on top (the 9 pt
  `andromeda-widget-mixer-name`, vertically centered in it), then a 44 dp line with icon (32 dp slot),
  slider and mute button (32 dp slot), as today. Compact rows (under 4 columns) stay 40 dp. Rows sit 12 dp
  from the card edges, with no gap between rows. At the default 4×2 the output row and one app row both fit.
- **Overflow scrolls.** The "+N" chip and its Open Sound action are removed. All rows live in a vertical
  `St.ScrollView` (hscrollbar NEVER, vscrollbar AUTOMATIC, overlay scrollbars like the Notes list, Rev 47 of
  spec 32, but always shown while the list overflows, so the user sees there is more), so every app row is
  reachable. A picker preview's scroll view isn't reactive, so wheel scrolling moves the picker. A wheel or touchpad scroll over the card scrolls the list;
  dragging a slider still sets that row's volume and never scrolls.
- "No apps are playing sound" stays under the output row. The preview shows the same rows (Speakers, Music,
  Web) and scrolls the same way.
- Supersedes "Rows that don't fit are dropped from the bottom; a "+N" chip ..." in Part A above.
