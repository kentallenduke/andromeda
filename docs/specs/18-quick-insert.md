# 18 Quick Insert

Boards: "QuickInsert" (in context), "QuickInsertSearch" (typing "heart"),
"QuickInsertCategories" (category menu open, Math & units). The feature follows Googlebook's
insert picker (called Quick Insert on ChromeOS). The boards use the olive light theme.
Real colors come from `features/dynamicColor.js`.
Files: new `features/quickInsert.js`, new `lib/insertText.js`, new `data/emoji.json` and
`data/symbols.json` (generated, committed), new `tools/gen-quick-insert-data.py`,
`features/clipboard.js` (read-only access to its history, ignore our own temporary copies),
`extension.js` (register, mode `user` only), `features/dynamicColor.js` (colors),
`stylesheet.css`, schema keys + prefs rows, probe steps. Depends on 08 (clipboard history,
including pinned items).

## Opening and closing
- Shortcut key `quick-insert-shortcut` (as), default `['<Super>q', '<Super><Shift>F23']`
  (the Copilot key sends Super+Shift+F23). Toggle key `quick-insert-enabled` (b, default
  true) + one prefs row each (the shortcut row like the clipboard shortcut row).
- Opening remembers the focused window and the latest caret rectangle from
  `Main.inputMethod`'s `cursor-location-changed` (track it while enabled, like stock
  `ui/keyboard.js` does; the rect is in stage coordinates). Then `Main.pushModal` the popup
  and focus the search entry.
- Placement (search pill top-left corner, 400 wide):
  1. caret known and less than 1 s old: x = caret x - 16, y = caret bottom + 8; if the
     pill + results (measure at 420 tall) don't fit below within the work area, put the
     results card *above* the pill and the pill above the caret (caret y - 8 - 56);
  2. else centered horizontally on the focused window, top at window y + 1/4 of its height;
  3. else centered on the pointer's monitor work area, at 1/4 height.
  Clamp to the work area with 16 margin on every side.
- Open animation: opacity 0 → 255 and scale 0.95 → 1 (pivot at the pill's caret side),
  150 ms ease-out-cubic. Close: opacity to 0 in 100 ms, then destroy. No animation when
  `enable-animations` is off.
- Esc, a click outside, the close button (empty search) or the shortcut again closes
  without inserting. Losing modal (lock screen, another grab) closes it.

## Layout (dp, from the boards)
Two separate surfaces stacked 4 apart, both 400 wide, panel color, README popup shadow
(`lib/softShadow.js`):

**Search pill** 56 tall, radius 28.
- Category button at x 16, y 12: 32 tall, radius 16, padding 0 4, tile color; contents a
  20 px icon then an 18 px chevron (down; up while the category menu is open), 4 apart.
  With "Search all": magnifier icon. With a category: that category's icon, primary fill,
  onPrimary content. Accessible name "Search all categories" / "<Category> category".
- Entry from x 76 to right 56, 16 px text, hint "Search to insert" (onSurfaceVariant).
- End button at right 12, y 16: 24 circle, transparent, 18 px × icon. Accessible name
  "Close" while the entry is empty, "Clear search" otherwise (clears, keeps focus).

**Results card** radius 28, padding 12, children 2 apart. Scrolls inside (overlay
scrollbar) when taller than the work area allows; max height = work area - pill - 4 - 32.
- Section header: 13 px 600, onSurfaceVariant, margin 4 12 8 for the first, 14 12 8 after.
- Rows: min height 56, tile fill, padding 0 16, a 20 px icon then the text column 14 apart;
  title 14 500 (one line, ellipsized), subtitle 12 onSurfaceVariant. Rows in a section are a
  grouped list: outer corners 20, inner 4 (a single row: 20 all round). Optional end text
  12 onSurfaceVariant (shortcut or "Enter to insert").
- The selected row (keyboard or hover): primary fill, onPrimary title, subtitle at 80%
  opacity. The first result is selected when results change.
- Character row (emoji, symbols): min 56, tile fill, padding 0 8, buttons 44 circle (radius
  22), 4 apart; emoji 24 px, symbols 22 px; a selected cell gets the primary fill. A "More"
  chevron button (44, 20 px chevron-right) at the end opens that category with the current
  query. Accessible names "Insert <name>" and "More emoji" / "More emoji for <query>".
- Browse chips (zero state only): 36 tall, padding 0 14, radius 18, tile fill, 13 px 500,
  8 apart in both directions, wrapping (St has no flex wrap: use a plain `St.Widget` with
  `Clutter.FlowLayout`, not a BoxLayout), padding 0 4 4. Clicking one selects that category.

### Rev (2026-11-04): card-edge Material scrollbar

- The results scroll view spans the full card width with overlay scrollbars. Keep its
  vertical padding at 12 px and move horizontal padding into the list (12 px on each side),
  preserving every result's position and width when scrolling becomes possible.
- Thumb: **4 px** wide, **2 px** radius, minimum height **48 px**; dynamic
  **onSurfaceVariant at 38%** idle and **60%** on hover/drag, with no trough. The scrollbar
  uses the requested Material 3 styling. The list scrolls vertically inside a 28 dp clip radius.
- Place the thumb **4 px** inside the card's right edge. The scrollbar's 4 px top/bottom
  padding plus the card's 12 px vertical padding leaves **16 px** clearance at both ends,
  inside the rounded shape. Share `.andromeda-card-scroll` only with the app drawer;
  GNOME 51 uses `.vhandle:hover` / `.vhandle:active` and `StBin#trough`, with `min-size`
  on `StScrollBar` enforcing the thumb's 48 px minimum.
- Probe overflowing provider results after a painted frame: overlay mode, scrollbar within
  6 px of the card edge, 4 px thumb/inset, 48 px minimum and corner clearance. Compare the
  same result with the bar hidden and visible: x and width stay fixed, with the original
  12 px content inset.

**Category menu** (opens under the category button, x = button x, y = pill y + 60):
232 wide, radius 16, surfaceContainer fill, shadow `0 8px 28px rgba(0,0,0,0.3)` (soft
shadow), padding 8 0. Items 48 tall, padding 0 16, 20 px icon then label 14 px, 14 apart;
the current one secondaryContainer fill and 600. Items: Search all, Emoji, Symbols,
Clipboard, Files, Date & time, Math & units. Keyboard: Up/Down/Enter/Esc; it's a radio
group for AT-SPI. The pill's category button toggles it; Alt+Down opens it from the entry.

Icons: use symbolic theme icons (`edit-find-symbolic`, `face-smile-symbolic`,
`emblem-favorite-symbolic` for Symbols, `edit-paste-symbolic`,
`text-x-generic-symbolic`/`image-x-generic-symbolic` for files by type,
`x-office-calendar-symbolic`, `accessories-calculator-symbolic`, `pan-down-symbolic`,
`pan-up-symbolic`, `go-next-symbolic`, `window-close-symbolic`). Caps Lock row: add
`icons/caps-lock-symbolic.svg` (an upward arrow over a bar, our own drawing).

## Zero state (empty search, "Search all")
Section **Suggested**, in order (skip a row whose source is empty):
1. the newest clipboard item (text: first line; image: "Image"; files: file name), subtitle
   "Clipboard · copied <relative time>";
2. the newest file from Files' recents, subtitle "Files · <parent folder name>";
3. a character row: recent emoji/symbols (most recent first) padded with the defaults
   😀 👍 ❤️ 🎉 → ° (6 cells) + More;
4. "Turn on Caps Lock" / "Turn off Caps Lock" (reflects the current state), end text
   "Super+Alt".
Section **Browse**: the chips Emoji, Symbols, Clipboard, Files, Date & time, Math & units.

- With Dictation on, **Dictate** sits above Caps Lock and starts tap-to-talk dictation. [Spec 103 Rev 2](103-dictation.md#d-drop-in-dictate-row-featuresquickinsertjs)

## Search
Debounce 80 ms. Case- and accent-insensitive (`GLib.utf8_casefold` of
`GLib.utf8_normalize(..., GLib.NormalizeMode.ALL)`). With "Search all", show sections in
this order, each only if it has results: **Math & units** (if the query parses), **Emoji**
(one row, 6 best + More), **Symbols** (one row, up to 6 + More), **Clipboard** (up to 3),
**Files** (up to 3), **Date & time** (if it matches). A selected category shows only that
section, with more results (emoji/symbols as rows of 7 cells, lists up to 20). No results:
one row "No results" (not selectable). Matched text in titles is bold (Pango markup,
escaped).

Ranking within a section: exact name, name prefix, word prefix, keyword prefix, substring;
recent use breaks ties.

### Sources
- **Emoji**: `data/emoji.json`, generated by `tools/gen-quick-insert-data.py` from
  `emoji-test.txt` (fully-qualified only; group/subgroup order kept; pass the 18.0 file from
  https://www.unicode.org/Public/18.0.0/emoji/emoji-test.txt with `--emoji-test`; v58 stopped
  committing it, `data/emoji.json` stays committed) and CLDR annotations
  `/usr/share/unicode/cldr/common/annotations/en.xml` + `annotationsDerived/en.xml` (name =
  `type="tts"`, keywords = the `|` list). Skip emoji newer than the generator's
  `--max-version` (default 16.0; fonts lag Unicode). Skin-tone variants are stored under
  their base emoji, not as separate entries. Format: `[{"e": "😀", "n": "grinning face",
  "k": ["face", "grin"], "g": 0, "t": ["👋🏻", ...]?}, ...]` plus a group list. Keep it under
  1 MB; load lazily on first open, then keep it.
- Emoji category view: recent first, then the groups with their 13 px headers (Smileys &
  emotion, People & body, Animals & nature, Food & drink, Travel & places, Activities,
  Objects, Symbols, Flags). Right-click or Shift+Enter on an emoji with tones opens a small
  row of the 6 variants (same cell style, in a tile popover under the cell); the chosen
  tone is remembered per base emoji.
- **Symbols**: `data/symbols.json` from `/usr/share/unicode/ucd/UnicodeData.txt` names,
  the generator taking these blocks: Arrows, Mathematical Operators, Supplemental Math
  Operators (basic subset ≤ U+2AFF), Currency Symbols, Letterlike Symbols, Number Forms,
  General Punctuation (printable only), Latin-1 Supplement symbols (¡–¿, ×, ÷), Greek and
  Coptic letters, Miscellaneous Technical (common subset), Geometric Shapes, Miscellaneous
  Symbols and Dingbats that are not emoji presentation by default. Name lowercased.
- **Clipboard**: the clipboard feature's items (pinned first, then history), text items
  matched on their text, files on names; images only in the zero state and category view.
  Subtitle "Copied <relative time>" or "Pinned". Read through an exported accessor from
  `features/clipboard.js`; don't duplicate its storage.
- **Files**: recents from `~/.local/share/recently-used.xbel` (`GLib.BookmarkFile`, newest
  first, existing local files only) and, for search, LocalSearch over D-Bus
  (`org.freedesktop.LocalSearch3`, `/org/freedesktop/LocalSearch3/Endpoint`, or
  `/org/freedesktop/Tracker3/Endpoint` on LocalSearch 3.12; `fts:match` with each word as a
  prefix, then the first 20 of up to 100 rows whose name holds every word, 2 s timeout, async,
  canceled on the next keystroke); if LocalSearch isn't running, search the recents and the
  top level of XDG Desktop/Documents/Downloads/Pictures by name. Subtitle = parent folder
  name (home-relative). Icon by content type.
- **Date & time**: queries like "today", "now", "date", "time", "tomorrow", "yesterday",
  weekday names ("monday" = the next one), "next week". Rows: the long date ("Monday,
  November 2, 2026"), ISO date (2026-11-02), time (16:05 or 4:05 PM following
  `org.gnome.desktop.interface clock-format`), date + time. Category view without a query
  lists those for today.
- **Math & units**: a small recursive-descent parser (no `eval`, no `Function`): numbers
  (decimal separator `.`, `,` thousands ignored), + − × ÷ * / ^ %, parentheses, unary
  minus, constants pi e, functions sqrt sin cos tan log ln abs round. Units: "<n> <unit> in|to
  <unit>" for length (mm cm m km in ft yd mi), mass (g kg oz lb), temperature (C F K),
  volume (ml l gal qt cup floz), data (B KB MB GB TB, 1000-based; KiB MiB GiB 1024-based),
  time (s min h day). Rows: the result (title 18 px 600, subtitle the expression, end text
  "Enter to insert") and "<expression> = <result>" ("Insert with the expression").
  Format results with up to 10 significant digits, no trailing zeros.
- **Caps Lock**: toggle with the virtual keyboard (Caps_Lock press + release); the row
  closes the popup first.

## Inserting (`lib/insertText.js`)
`insertText(text, {window, files})` runs after the popup has closed and the modal is popped:
1. Wait (up to 300 ms, polling each frame) until `global.display.focus_window` is the
   remembered window again. If focus went to another window, don't insert anything.
2. Wait up to 300 ms for `Main.inputMethod.currentFocus` to be the client's, then
   `Main.inputMethod.commit(text)` (what the on-screen keyboard does for Wayland clients with
   text-input). Shell's own focus (`ClutterTextInputFocus`) doesn't count: it stays behind when the
   popup's entry closes, and a commit to it is lost (2026-12-14). It counts only while a Shell actor has
   key focus, so dictation into Andromeda's own fields keeps working. Quick Insert drops the insertion
   when `Main.modalCount` is non-zero at any point of the wait: a popup opened meanwhile (Drop-in
   reopened, the launcher) has key focus and its entry would get the commit.
3. Otherwise (X11 clients, Chromium without its IME flag, Qt without text-input, GTK apps with
   `GTK_IM_MODULE=ibus`): paste, unless focus moved or a popup opened during the wait.
   Save the current text clipboard (`get_text`), set ours, press Ctrl+V with the clipboard
   feature's virtual keyboard approach (Ctrl+Shift+V for terminals: wm_class matching
   ptyxis, gnome-terminal, kgx, console, kitty, alacritty, foot, wezterm, konsole, xterm,
   tilix, terminator, blackbox), then 500 ms later restore the saved text if the clipboard
   still holds ours. Tell the clipboard feature to ignore this copy (a module-level
   "ignore next owner change carrying this text" token), so it doesn't enter the history.
   A clipboard with no text is put back too (2026-12-14) when it offers `image/png` (kept as PNG) or
   a single format (kept as it is, so a JPEG-only copy stays JPEG), up to 32 MB. A copy with text and
   other formats comes back as its text only, and other multi-format copies aren't put back.
4. Files: put `text/uri-list` (`file:///…\r\n`) on the clipboard and paste (no restore).
   Images from the clipboard history: re-set their original mime + bytes and paste.
Record the inserted emoji/symbol in the recents (max 24) in
`~/.local/share/andromeda/quick-insert.json` (`{"recent": [...], "tones": {...}}`), written
with `replace_contents_async`, never on every keystroke.

## Keyboard and accessibility
- Entry keeps focus while browsing; Up/Down move the selection through rows and into
  character rows (Left/Right move between cells there; Down from a row's cell goes to the
  next row), Enter inserts the selection, Tab/Shift+Tab move focus pill button → entry →
  end button, Ctrl+Backspace clears. Page Up/Down scroll.
- Every row/cell is an `St.Button` with an accessible name; the results list announces
  "<n> results" through the entry's accessible description.
- The popup is reachable with a pointer: hover selects, click inserts.

## Lifecycle
- enable(): keybinding, settings signals, input-method signal. disable(): close and destroy
  the popup if open (pop modal), remove the keybinding, cancel searches/timeouts, disconnect
  everything. Data loaded from disk can stay in module scope.
- Not on the lock or login screen.

## Probe
`PROBE_MODE=quick-insert` and in the full run: open with the shortcut action (call the
handler), check placement against a fake caret rect and without one, the zero-state
sections, "heart" results (emoji row has ❤️ first, Symbols has ♥), "12 * 7 + 3" → 87,
"5 km in mi" → 3.10686, "today" → ISO date row, Esc closes and pops modal, Enter on an
emoji with a GTK4 test window focused commits through `Main.inputMethod` (or falls back to
paste; check the test entry's text), no history entry added by the paste fallback,
enable/disable twice with the popup open leaves no actors. `PROBE_MODE=shots` saves
`quick-insert-zero.png`, `quick-insert-search.png`, `quick-insert-categories.png`.

## *Rev 2* Opens at the pointer, narrower, Calendar/Clocks/Contacts/Weather (user request 2026-11-03)

1. **Placement follows the mouse pointer like the clipboard popup** (`features/clipboard.js`
   `_togglePopup`: it anchors at `global.get_pointer()`). Replace the caret / window /
   monitor rules: the pill's top-left goes at (pointer x − 16, pointer y + 8), results
   below; if pill + results (measured at 420 tall) don't fit below in the pointer's monitor
   work area, put the pill above the pointer (pointer y − 8 − 56) with the results card
   above it, as the caret rule did. Clamp to the work area, 16 margin. Animation pivot on the
   pointer side. Drop the caret tracking (`cursor-location-changed`) if nothing else needs it.
2. **Width 344** (was 400) for both surfaces. Emoji/symbol rows: keep 6 cells + More in
   "Search all"; in a category view use as many cells per row as fit (7 at 344 if the cell
   is 44; otherwise 6). Long titles ellipsize; nothing may overflow horizontally.
3. **New sources** through the apps' GNOME Shell search providers (the same D-Bus interface
   the overview uses, `org.gnome.Shell.SearchProvider2`). The user has these as Flatpaks:
   `org.gnome.Calendar`, `org.gnome.clocks`, `org.gnome.Contacts`, `org.gnome.Weather`.
   Find each provider's `.ini` in every `$XDG_DATA_DIRS/gnome-shell/search-providers/`
   (incl. `/var/lib/flatpak/exports/share` and `~/.local/share/flatpak/exports/share`):
   `DesktopId`, `BusName`, `ObjectPath`, `Version`; skip a provider whose app isn't
   installed. Calls are async (`Gio.DBusProxy` or `Gio.DBus.session.call`), **1.5 s
   timeout**, canceled on the next keystroke; a provider that errors/times out is skipped
   for that query, not fatal. `GetInitialResultSet(terms)` then `GetResultMetas(ids)` (name,
   description, gicon/icon-data). Start the providers' D-Bus services (StartServiceByName,
   async) when the popup opens so the first query is fast. Don't call stock
   `remoteSearch.js` objects; read it for the .ini parsing rules.
   - Sections in "Search all", after Date & time: **Calendar** (up to 3), **Contacts** (3),
     **Clocks** (3), **Weather** (2). A category view shows up to 20.
   - Row: the provider's icon (or the category icon), title = meta name, subtitle = meta
     description. **Enter inserts text**: Calendar `"<name>, <description>"`; Contacts the
     description if it looks like an email or phone number, else the name; Clocks and
     Weather `"<name> <description>"` trimmed. **Shift+Enter (and the row's end button,
     a 20 px `go-next-symbolic`) opens it in the app** with `ActivateResult(id, terms,
     timestamp)` and closes Quick Insert.
   - Browse chips and category menu entries: Calendar (`x-office-calendar-symbolic`),
     Clocks (`preferences-system-time-symbolic`), Contacts (`avatar-default-symbolic`),
     Weather (`weather-few-clouds-symbolic`), after Math & units. Hidden when the provider
     isn't installed.
   - Category view with an empty query: Calendar lists today's events from the shell's own
     event source (the one `features/calendar.js` reads from the date menu); Weather shows
     the current conditions for the shell's weather location (GWeather, as `lib/weather.js`
     / `features/calendar.js` do: `"<location>: <temp>, <summary>"`); Clocks shows the
     local time plus the shell's world clocks if any are configured; Contacts shows
     "Type to search contacts" (not selectable).
   - Typing "weather" or "time in <city>"/"<city> time" also queries those providers with
     the city term.
4. Probe: placement at a given pointer (below; flipped near the bottom; clamped near the
   right edge); width 344 and no child wider than the surface; a fake SearchProvider2
   service exported on the probe's session bus (+ its .ini in the probe's data dir) feeds
   each new section, Enter inserts the right text, Shift+Enter calls ActivateResult, a
   provider that never answers is skipped after 1.5 s without blocking the others. Shots:
   `quick-insert-zero.png`, `quick-insert-search.png` (query "lis" with fake calendar,
   contacts, clocks and weather results), `quick-insert-categories.png`.

## *Rev 3* Search pill always on top, no Browse chips (user request 2026-11-03)

1. **Remove the Browse section** (header + chips) from the zero state. Categories stay
   reachable from the pill's category button menu. Drop the chip code and the
   `.quick-insert-chip(s)` CSS if nothing else uses them.
2. **The search pill is always the top surface**, results card below it, whichever side of
   the pointer the popup opens on. Below the pointer (fits): pill top at pointer y + 8, as now.
   Doesn't fit below: move the whole stack (pill, 4 gap, results) up so its **bottom** sits at
   pointer y − 8; clamp to the work area with the 16 margin. Never put results above the pill.
   Animation pivot: pointer x, and y = 0 when below / 1 when above.
3. **Stacking:** the pill paints above the results card, so the card's soft shadow never draws
   over the pill (today the scroll view is added after the pill and its shadow lies on top of
   it, the "layering shadow" in the user's screenshot). Add the pill last (or raise it with
   `set_child_above_sibling`) and keep the soft shadows attached to their own surfaces.
4. Probe: zero state has no Browse header/chips; flipped placement near the bottom keeps the
   pill's y < the results card's y and the stack bottom ≤ pointer y − 8; the pill is the last
   child of the surfaces container. Shot `quick-insert-zero.png` plus a new
   `quick-insert-flipped.png` (pointer near the bottom of the work area).

## *Rev (2026-11-06)* No dropdown; categorized emoji picker

**Remove the search icon's dropdown.** The pill's start becomes a plain 20 px `edit-find-symbolic` in a 40 slot, `onSurfaceVariant`, not a button, no chevron. Delete the category menu: `_toggleCategories`, `_categoryMenu`, `_categoryButtons`, `_menuCategories`, `_menuIndex`, Alt+Down, its key handling, `.quick-insert-menu*`, its `dynamicColor` rules, probe steps. Entering a category stays through the Browse chips and the More buttons. Inside a category the slot shows that category's icon on a 32 circle in primary/onPrimary as a button (accessible name "Back to all"): clicking it, or Backspace on an empty entry, returns to Search all. Zero state's Browse row stays.

**Emoji picker.** Use a pinned category bar and one continuous scrolling list. Replaces `_characterPage`'s "Page N of M" paging, `_page`, `_pageCount`, `_changePage`.
- **Tabs**, pinned at the top inside the results card, always visible while scrolling, 10 of them in Gboard's order: Recents, Smileys & Emotions, People, Animals & Nature, Food & Drink, Travel & Places, Activities & Events, Objects, Symbols, Flags. Icons: theme `emoji-recent-symbolic`, `emoji-people-symbolic`, `emoji-body-symbolic`, `emoji-nature-symbolic`, `emoji-food-symbolic`, `emoji-travel-symbolic`, `emoji-activities-symbolic`, `emoji-objects-symbolic`, `emoji-symbols-symbolic`, `emoji-flags-symbolic`, 18 px in a 32 circle, evenly spaced across the card's inner width. Selected tab: primary fill, onPrimary icon. Accessible names are the category names. These group names replace `data/emoji.json`'s display names at render; don't regenerate the data. Recents hides when empty.
- **List**: header row (13 px 600, onSurfaceVariant, the category name) then rows of 6 cells for each category, in order. Clicking a tab scrolls to its header without animation; scrolling updates the selected tab from the scroll position.
- **Virtualized**: rows are a fixed height, so the list's total height is computed, and only rows within one viewport above and below the visible range have actors. Reuse row actors or build and destroy them from `vadjustment` `notify::value` coalesced in a Meta later, never in allocation, never relayouting from it. Opening the picker must not create 1906 buttons; no more than ~120 cells may exist at any time. Color emoji rasterization is the expensive part, so this is the main saving.
- **Lookups**: build `Map`s by emoji string once after `_data()` loads and use them for the zero state's recents instead of `[...emoji, ...symbols].find` per item. Warm `_data()` at enable from a low-priority idle so the first open doesn't parse JSON.
- **Keyboard**: arrows move by data index (6 per row), scrolling the target in and building its row; focus never lands on a destroyed actor. Tab reaches the tabs row; Left/Right there changes tab; Enter inserts. Right-click and Shift+Enter tones still work.
- **Search within emoji** (typing while in the category): no tabs, the same virtual list over the ranked results with one header, so large result sets stay fast. Symbols category: same list with its one header and no tabs.
- Search-all rows, the 6-cell-plus-More row, recents recording and tone memory don't change.
- Performance targets, measured in the probe at 1.667 on 2560×1600: first paint of the emoji category after clicking its chip ≤ 80 ms, tab jump ≤ 40 ms, scrolling end to end with no frame > 33 ms after glyphs are cached, cell count ≤ 120. Report the numbers.

Probe: tabs order, jump, scroll-spy, end of list reachable (Flags' last emoji), keyboard across a built boundary, tones, insert, Back to all, Backspace, no `_categoryMenu` left, `quick-insert-emoji.png`.

## *Rev (2026-11-06b)* Size limit, category menu back, no pill shadow (user request 2026-11-06)
Replaces "Remove the search icon's dropdown" and the Browse chips in the earlier 2026-11-06 Rev. The emoji picker's tabs and virtual list stay.
- **Maximum size**: the results card is at most 420 tall in every state (zero state, search and category lists, emoji included), and still limited by the work area as now. Past that it scrolls with the existing `andromeda-card-scroll` scrollbar.
- **No Browse**: no Browse header or chips anywhere. Their categories are reached through the restored menu.
- **Category button**: the pill's start is a button again, as before b0e3a25: the search icon then an 18 chevron, 4 apart (down, up while the menu is open), with a visible pill background at rest (`secondaryContainer`-like tone from the popup's roles, fully round) so it reads as clickable, and hover, active and focus states. It opens the category menu restored from b0e3a25^, with its keyboard behavior, and the chosen category shows its name and icon in the button as it did.
- **No shadow on the search pill**: remove its soft shadow, which falls on the card below. The card keeps its own.

## *Rev (2026-11-07)* Faces by default, one category at a time, scrollbar clear of the rows (user request 2026-11-07)
"The scrollbar is being covered, fix this. Also, don't show all emojis in the quick insert, just do only faces (as default)."

Supersedes the continuous list and scroll-spy in Rev (2026-11-06). The tabs, the virtual rows, keyboard handling and tones stay.

**One category at a time.** With no query, the Emoji category shows one section: its header and its rows. It opens on Smileys & Emotions, also when Recents has entries. A tab shows only its own category, from the top with its first emoji selected, and the selected tab is simply the one showing. Recents still hides when empty. A query still searches every emoji, in the one-section list with no tabs, and clearing the query goes back to Smileys & Emotions. Symbols don't change.

The card is `maxHeight` tall whenever the tabs show, so changing tab never resizes or moves it, including on a short Recents.

**Scrollbar.** Measured on the user's screenshot at 1.667: rows end at 332 of the 344 card, the track sits at 332 to 336, and the hover thumb's 2 px spread makes it 330 to 338, so the rows paint over its left edge. `.andromeda-card-scroll StScrollBar` goes from `padding: 4px 8px 4px 0` to `4px 4px 4px 0`, the 4 px inset the 2026-11-04 Rev specifies. Track 336 to 340, hover thumb 334 to 342: clear of the rows and inside the card. The rows and the list's padding don't change. The clipboard popup shares this class and gets the same inset.

Unverified in a shell (no probes while prototyping). To check: thumb idle and hovered beside the rows, each tab, Left and Right on the tabs, Tab from the entry reaches the selected tab, arrows and Enter inside a category, tones, a search and clearing it.

## *Rev (2026-11-08)* Redesign A: one sheet with category tabs (user choice 2026-11-08)
Board: `project/QIRedesignA.dc.html` on the mockups canvas (three states: zero, searching "heart", Emoji tab). The user picked direction A out of three. This Rev **supersedes** the two-surface layout (pill + results card, Rev 3), the category button and dropdown menu (Rev 2026-11-06b), and the separate pill shadow. Kept: opening at the pointer and the flip above it (Rev 2, Rev 3 placement with the whole sheet instead of the stack), sources, ranking, inserting, recents and tones, the virtual emoji rows, one emoji group at a time (Rev 2026-11-07), the 420 list cap, the `andromeda-card-scroll` scrollbar.

### Sheet
- **One surface**, `.quick-insert-sheet`: 360 wide, padding 6, radius 28, vertical. Blurred like the other popups: `blurSurface(sheet, 'quick-insert')`, the menus' translucent panel fill (`rgba(panel, 0.72 dark / 0.80 light)`, the same rule as `.quick-insert-results.chromeos-blur` today) and one soft shadow on the sheet (the card's current shadow). No other blurred or shadowed surfaces inside it. Remove `_pill`/`_card` as separate surfaces and their shadows; the `_surfaces` container may stay as the positioned parent.
- Children top to bottom: search field, category tabs, hairline, list (scrolls), footer.
- **Height**: field + tabs + hairline + list + footer, where the list is its content height capped at 420 (and the work area, as now). With the Emoji tab showing, the list is always the cap so tabs never resize the sheet (as Rev 2026-11-07).
- Placement as Rev 3 with the sheet as one block: top-left at pointer + 8 when it fits below; otherwise its bottom at pointer y − 8; clamped to the work area with the 16 margin. Open/close animation and pivot unchanged.

### Search field
- 52 tall, radius 22, fill = the tile color at 72% (`rgba(tile, 0.72)`), padding 0 8 0 16, spacing 12.
- Start: 20 px `edit-find-symbolic`, not a button, secondary ink (popupInk textVariant).
- Entry: 16 px, placeholder "Search to insert" ("Search emoji" while the Emoji tab is selected, "Search <category>" for other tabs).
- End: 36 circle icon button, 18 px `window-close-symbolic`; accessible name "Close" with an empty query (closes Quick Insert), "Clear search" with text (clears it). Hover/active state layers 8%/12% of onSurface.

### Category tabs
- Row padding 8 6, eight 36 circles spread edge to edge (equal gaps, first and last at the padding).
- In order: All `view-app-grid-symbolic`, Emoji `face-smile-symbolic`, Symbols `emoji-symbols-symbolic` (Adwaita has no symbolic emblem-favorite; it fell back to a color heart), Clipboard `edit-paste-symbolic`, Files `text-x-generic-symbolic`, Date & time `x-office-calendar-symbolic`, Math & units `accessories-calculator-symbolic`, More `view-more-horizontal-symbolic`. Icons 20 px. Accessible names and tooltips are the category names; More is "More categories".
- Selected tab: primary fill, onPrimary icon. Others: transparent, secondary ink; hover 8%, active 12% state layers; focus ring like the other Quick Insert buttons.
- **More** opens a small unified popup menu (a `PopupMenu` anchored to the More button, styled like the other menus, blurred via the normal 'menus' path) listing the providers (Calendar, Contacts, Clocks, Weather, each with its icon). Choosing one selects that provider category; while a provider category is active the More tab shows the selected style and that provider's icon. Escape or clicking outside closes just this menu.
- Selecting a tab = entering that category (today's `_setCategory` behavior), keeping the query. Backspace on an empty entry inside a category returns to All. Delete `_toggleCategories`, `_categoryMenu`, `_categoryButton(s)`, the chevron, `_menuCategories`, `_menuIndex`, Alt+Down, `.quick-insert-category*` and `.quick-insert-menu*` CSS and their `dynamicColor` rules, and the probe steps for them.

### Hairline and list
- Hairline: 1 px, margin 0 16, divider ink (popupInk.divider); draw it with `lib/hairline.js` `addDeviceHairline` so it is one device pixel at fractional scales.
- Section headers: 13 px 600, secondary ink, margin 12 16 4 (10 16 4 under the emoji group strip).
- Rows: no gaps between rows; radius 22; padding 0 16; spacing 14; min height 56 with a subtitle, 48 without. Title 14 px 500 (ellipsized), subtitle 12 px secondary ink. Hover 8% state layer; the keyboard-selected row is primary fill with onPrimary title, subtitle at 80%. Shortcut badges (e.g. "Super+Alt"): 12 px, padding 2 8, radius 6, field fill.
- Character rows: 44×44 cells, radius 22, gap 4, row padding 0 8 (4 8 in the zero state). Zero state: **7** cells (recents first, then defaults `😀 👍 ❤️ 🎉 😂 → °`), no More cell. Search results: up to 6 matches plus a More cell (`view-more-horizontal-symbolic`, "More emoji for <query>") that selects the Emoji (or Symbols) tab keeping the query. Selected cell: primary fill.
- Highlight of the matched query text in titles stays as today if present; no new work.

### Emoji tab
- Under the hairline, a group strip: padding 8 10 0, the 10 group tabs (existing icons and order, Recents hidden when empty) as 30 circles, 18 px icons, spread edge to edge. Selected group: primary at 18% fill, icon in primary (`rgba(primary, 0.18)` / `c.primary`); others transparent, secondary ink.
- Then the group header and a **7-column** grid (was 6) of 44-tall cells, gap 4, padding 0 8, still virtualized with the existing row reuse; update `CHARACTER_COLUMNS`, row height (44 + 4 gap = 48) and overscan so no more than ~120 cells exist. Keyboard moves by 7 per row.
- Symbols tab: same grid with its one header and no group strip.

### Footer
- Hairline margin 6 16 0 (device hairline), then one row: padding 10 16 8, spacing 16, 12 px secondary ink: "↑↓ Move", "Enter Insert", "Tab Categories". Not focusable, hidden from AT except as the sheet's accessible description.

### Keyboard
Typing always goes to the entry. Up/Down move the list selection (grid moves by 7 inside character grids, Left/Right within a row). Enter inserts. **Tab** moves focus from the entry to the selected category tab; Left/Right there change the category immediately; Tab or Escape returns to the entry (Escape on the entry closes). Shift+Tab mirrors. Inside the Emoji tab, Tab from the category tabs reaches the group strip, then back to the entry. Right-click and Shift+Enter tones unchanged.

### Colors (dynamicColor.js)
Sheet: panel at the blur alpha (and the opaque panel when blur is off). Field and badges: tile at 72%. Text, icons, headers, hint: popupInk (neutral). Selected tab/row/cell: primary/onPrimary. Group strip selection: primary 18% / primary. Remove the rules of deleted classes. Light and dark both.

### Performance
Opening must not build more actors than today: tabs and footer are built once per sheet; the emoji grid stays virtualized (≤ 120 cells). No `get_allocation_box()` or sizing from allocation signals. Measure in the probe: open to first paint, Emoji tab first paint, group switch, and report.

### Probe
Update `quickInsert`/`quickInsertEmoji` steps in `tools/probe/probe-ext/extension.js` to the new structure: one `.quick-insert-sheet` with the blur effect and no other blurred surface inside; 8 tabs in order, each selects its category; More opens the provider menu and choosing Weather selects it; Tab/Left/Right/Escape focus behavior; zero state has 7 cells and no More cell; search "heart" shows the More cell and it switches to Emoji with the query; Emoji tab: group strip, 7 columns, ≤ 120 cells, group switch, keyboard by 7, tones, insert; footer present; Backspace returns to All; flipped placement keeps the sheet inside the work area. Shots: `quick-insert-zero.png`, `quick-insert-search.png`, `quick-insert-emoji.png`, `quick-insert-more.png`, `quick-insert-flipped.png`. Remove assertions for the deleted pill/card/category menu.

## *Rev (2026-11-08)* Sheet drop shadow (user choice)
The sheet gets the mockup's shadow back: `0 10px 50px rgba(0,0,0,0.25)`, chosen over two stronger variants. Spec 30 Rev 5 has how blurred surfaces draw it, as a ring outside the rounded sheet.

## *Rev (2026-12-10)* Snippets: your own saved texts (user-approved plan, 2026-12-09)
Saved texts (an address, a signature, a reply) you can insert anywhere. Everything happens inside Quick Insert; there is no preferences page or setting.

### Data
- `~/.local/share/andromeda/snippets.json`: `{"schema": 1, "snippets": [{"id", "name", "text"}]}`, mode 0600, replaced atomically, read once
  asynchronously when the feature turns on. A missing file is an empty list. A file that can't be parsed is kept as it is, logged once, and Snippets shows
  "Couldn't read your snippets" with no way to overwrite it. Uninstall (spec 28) treats it like the other user data in that folder.
- Order: newest edit first. Limits: 100 snippets, 60 characters in a name, 4,000 in a text. The New row is disabled at 100 with the subtitle "You can save up to 100".
- `lib/snippets.js` owns parsing, validation, saving and ranking and imports no Shell modules, so a host test runs it under plain gjs.

### Finding and inserting
- **More menu:** "Snippets" comes first, always shown, above the providers. Choosing it selects the category; the More tab shows the Snippets icon
  (`document-edit-symbolic` unless a better bundled symbolic exists), as providers do today. The hint is "Search snippets".
- **Snippets category:** a "New snippet" row (`list-add-symbolic`), then one row per snippet: its name over the text's first non-empty line.
  Enter or click inserts the text through the existing insert path (terminal handling included). Each snippet row ends with a 32 px pencil button, "Edit <name>",
  shown while the row is hovered, selected or the button has focus; `F2` or `Ctrl+E` on the selected row edits it too.
- **All tab with a query:** a "Snippets" section before Emoji, up to 3 matches, ranked by name first and then by text. With no query it doesn't show.
- No snippets yet: the category shows only New snippet, with the subtitle "Save text you type often".

### Editor
- The editor replaces the tabs, list and footer inside the same sheet (same width and placement, height from its content). The modal stays. The search field is
  replaced by a header: a back button and the title "New snippet" or "Edit snippet".
- **Name**: one line, hint "Name". **Text**: several lines, wraps, hint "Text to insert", 6 lines tall and scrolling past that. Both use the field fill and radius 16.
- Buttons, right to left: **Save** (filled), **Cancel**; when editing, **Delete** on the left. Delete asks once: it changes to "Delete?" and a second press within
  4 s deletes. Save is disabled while the text is blank. An empty name becomes the text's first non-empty line, cut to 60 characters.
- Keys: Tab moves through name, text and buttons; Enter in the name moves to the text; Enter in the text is a new line; `Ctrl+Enter` saves; Escape or Back returns to
  the Snippets category without saving. The shortcut or a click outside closes Quick Insert without saving.
- After saving or deleting, Quick Insert returns to the Snippets category with the saved row selected. If the file can't be written, the editor stays open with
  "Couldn't save the snippet" above the buttons.

### Holds at
Scale 1, 1.667 and 2; Large Text (heights from preferred sizes); right-to-left; light, dark and High Contrast, with colors from the same roles as the sheet's
existing fields and buttons. The entries follow docs/st-gjs-gotchas.md: not editable until focused, through `editWhileFocused()`.

### Checks
- Host test for lib/snippets.js: parse, bad file, limits, name fallback, ranking, save failure, order.
- Probe `quickInsertSnippets`: create, search in All, insert into the test window, edit, delete with the second press, Escape keeps the old text, the sheet stays in
  the work area at Large Text. Its snippets file lives in the probe's own data dir.

## *Rev 2026-12-12* A held shortcut opens once
Holding the shortcut sent key repeats, and each repeat opened or closed the panel again, so it could end up closed. The
shortcut now ignores key repeat (`Meta.KeyBindingFlags.IGNORE_AUTOREPEAT`), like dictation and rewriting. Same change for
the Magic Pointer shortcut (spec 13) and the clipboard shortcut (spec 128).

## *Rev 2026-12-14* Rewrite selected text (user decision)
Quick Insert offers to rewrite the text you just selected, when a local model is ready. Rows, page and behavior: [spec 126 Rev 1](126-rewrite-selected-text.md). Without a fresh selection nothing here changes.

## *Rev 2026-12-16* File search uses the index
On LocalSearch 3.12 (Fedora 45) the endpoint has another object path, so every search failed and fell back to recents and four folders. The
old `CONTAINS` filter also took 17 to 21 s on an index of 230,000 files, past the 2 s limit. Now both paths are tried and `fts:match` finds
files in 0.2 to 0.7 s on that index, each file once (it can be in several graphs). Files in subfolders show up again.
- A word matches from its start: "port" finds "port-list.txt" but not "report.txt". Recents still match anywhere in the name.
- **Known limit:** Tracker's client connects synchronously inside its async call, so a hung LocalSearch could hold the Shell up. Not seen in use.
- **Known limit:** LocalSearch indexes word stems, so "runn" misses "running.txt" while "run" and "running" find it.
- **Known limit:** with more than 100 matches by content, a match by name can be left out.

## *Rev 2026-12-29* The sheet keeps its place (public issue 8 by jitunayak)
The place was worked out again from each category's height, so switching between Emoji and a short Clipboard list moved the sheet, even from
one side of the pointer to the other. Now the side and the top are chosen once per opening, from the tallest the sheet can get, and only the
bottom edge moves. The top is the fixed edge above the pointer too, because the category tabs are there. This replaces "bottom at pointer
y - 8" for a sheet above the pointer: a short one now leaves a gap down to the pointer. Something taller than planned (the snippet editor,
Rewrite) moves the sheet up only as far as it must, and it stays there.

## *Rev 2026-12-30* No gap above the pointer (public issue 8, follow-up)
Rev 2026-12-29 left a short sheet far from the pointer when it opened above it, most of all on small screens, where it sat at the top of the
work area. A sheet above the pointer now takes its tallest height for every category, so it reaches down to the pointer and neither edge
moves. A short list has empty space under it. Below the pointer nothing changes: the height follows the results.
- **Known limit:** the snippet editor and Rewrite still use their own height, so above the pointer they can leave a gap under them.
- **Known limit:** where the tallest sheet fits on neither side of the pointer (the middle of a small screen, or Large Text on a short one),
  every category covers the pointer, not only the tall ones. It stays inside the work area.

## *Rev 2027-01-01* Above the pointer the sheet grows once (user decision)
Rev 2026-12-30 gave a sheet above the pointer its tallest height at once, which left about 170 px empty under the short Suggested list. The user
picked "grow once" instead. This replaces "always takes its tallest height". The side is still chosen once per opening, from the tallest the
sheet can get, and below the pointer nothing changes.
- Above the pointer the sheet opens at the height of its results, with its bottom edge 8 px above the pointer.
- When something taller shows (another category, search results, the snippet editor, Rewrite), the top moves up as far as it needs. The bottom stays.
- The top never moves back down until it closes: after growing, a short list still fills the sheet down to the pointer, so the tabs stay put.
  The list then uses all of that space, so after Emoji it can be 38 px over its 420 px cap (the height of the emoji group strip).
- **Known limit:** the tabs move up each time something taller than before shows. In practice that is once, since Emoji and long lists use the tallest height.
- **Known limit:** a snippet editor or Rewrite page shorter than the sheet was still uses its own height, so it can leave a gap under it.
- **Known limit:** where there is no room above the pointer for the height needed, the sheet starts at the top of the work area and covers the
  pointer. A short list then ends at the pointer again, with the tabs in the same place.
