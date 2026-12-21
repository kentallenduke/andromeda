# 156 More in drawer search: calculator, clipboard, notes, shortcuts, downloads, desks

User, 2026-12-21: lifted the feature freeze for exactly six drawer search scopes: (1) calculator and unit conversion, (2) clipboard
history, (3) notes, (4) keyboard shortcuts, (5) recent downloads, (6) desks by name. Browser bookmarks and tabs were not lifted.
Mockups (approved; calculator picked as A, the answer card): https://claude.ai/artifact/RijmfVAhBtRsS4mHLuPJUE.
Match the look, not the mockup's pixel numbers.

Spec 155 (drawer mic and translate) lands first; this spec builds on its branch state of `features/appDrawer.js`.

## Section order

Results show in this order (new ones marked): answer card (translate, dictionary or calculator; at most one, translate first,
then calculator, then dictionary), Windows (as today), Apps, **Desks**, Settings, **Keyboard shortcuts**, Web Search, **Clipboard**, **Notes**,
**Downloads**, Files, other apps' results, Search in Apps. Files keeps its place at the head of the other providers.

## 1. Calculator and unit conversion (answer card)

**Pure module** `lib/drawerCalculator.js`, unit-tested in `tools/drawer-calculator-test.js` (found by `tools/run-unit-tests.sh`).
No `eval`, no `Function`: a tokenizer and a precedence parser.

`calculate(query)` → `null` or one of:
- `{kind: 'math', expression, value, text}`: `expression` is the query as shown (trimmed, single spaces, `*` shown as `×`,
  `/` as `÷`, `-` as `−`), `value` a finite number, `text` the formatted value.
- `{kind: 'units', amount, from, to, value, text, others}`: `from`/`to` are unit objects `{id, symbol, name}`, `text` the formatted
  result with the target symbol (`152.4 cm`), `others` up to 3 formatted strings of the same amount in other common units of that
  quantity (not `from`, not `to`), in the unit table's order.

**Math grammar.** Numbers (`12`, `12.5`, `.5`, `1,234.5` with comma thousands groups, `1e3`), `+ - * / ^`, the symbols `× ÷ −`,
`x` between two numbers as times, unary minus, brackets `( )`, postfix `%` (`50%` = 0.5), `<a>% of <b>` (= a/100 × b), `<a> + <b>%`
and `<a> - <b>%` (= a × (1 ± b/100)), functions `sqrt`, `sin`, `cos`, `tan` (radians), `log` (base 10), `ln`, `abs`, `round`,
constants `pi`, `π`, `e`. A leading `=` is ignored. Case-insensitive. Precedence: brackets, functions, `^` (right associative),
unary minus, `% `, `× ÷`, `+ −`.

It answers only when the query has at least one operator, function or `% of`: a plain number (`2026`, `3.14`, `-5`) or a
date-like or version-like string (`12/21/2026`, `1.2.3`, `2026-12-21`) returns `null`. A phone-like string of digits and dashes
with more than one dash returns `null`. Division by zero, a non-finite result, or anything left unparsed returns `null`.

**Units grammar.** `<amount> <unit> in|to|as <unit>` and `<amount> <unit>` alone (then `to` is the quantity's first other unit in
the table order that differs from `from`, and `others` follow it). `<amount>` is a number as above (no expression). Units match
by symbol or name, singular or plural, case-insensitive (`gb`, `GB` and `Gb` are all gigabytes: there are no megabit or gigabit units), except
`B` alone (byte) and `b` alone (bit). Converting between quantities returns `null`.

Unit table (id, symbols / names; order = the order of `others` and of the default target):
- Length: `m` (m, meter, metre), `cm`, `mm`, `km`, `in` (in, inch, ", inches), `ft` (ft, foot, feet, '), `yd` (yd, yard),
  `mi` (mi, mile).
- Weight: `kg` (kg, kilogram, kilo), `g` (g, gram), `lb` (lb, lbs, pound), `oz` (oz, ounce), `st` (st, stone).
- Volume: `l` (l, L, liter, litre), `ml` (ml, mL), `gal` (gal, gallon: US), `qt` (quart: US), `cup` (cup: US, 236.5882365 ml),
  `floz` (fl oz, fluid ounce: US).
- Temperature: `c` (°C, C, celsius), `f` (°F, F, fahrenheit), `k` (K, kelvin). Converted by formula, not factor.
- Speed: `kmh` (km/h, kph), `mph`, `ms` (m/s), `kn` (kn, knot).
- Data size (1000-based, as GNOME shows sizes): `B` (byte), `kB` (kB, KB, kilobyte), `MB`, `GB`, `TB`, `bit` (b, bit).
- Time: `s` (s, sec, second), `min` (min, minute), `h` (h, hr, hour), `day` (d, day), `week` (wk, week).

Default target when none is given: length m↔ft (metric source → `ft`, imperial source → `m`), weight kg↔lb the same way, volume
l↔gal, temperature °C↔°F (`k` → °C), speed km/h↔mph, data → the next larger unit that keeps the value ≥ 1 (else the next smaller),
time → the next larger unit that keeps the value ≥ 1.

**Formatting** (`formatNumber(value)`): at most 10 significant digits, no trailing zeros, comma thousands groups, `−` (U+2212) for
negatives; below 1e-6 or at/above 1e15 in plain scientific form `1.5e-7`. Unit results keep at most 4 decimals (`others` chips 3) before
trimming; a unit value below 0.01 keeps 4 significant digits instead, so it never rounds to 0 (`1 oz in st` → `0.004464 st`). Examples: `15% of 240` → `36`; `2^10` → `1,024`; `1/3` → `0.3333333333`; `5 ft in cm` → `152.4 cm`, others
`1.524 m`, `60 in`, `1.667 yd`; `100 f to c` → `37.7778 °C`; `1.5 GB in MB` → `1,500 MB`.

**Card.** In the dictionary card's shape (`features/drawerDictionary.js` `DrawerDictionaryCard`): calculator icon in the icon circle
(`accessories-calculator-symbolic`), headline the result `text`, subheading `<expression> =` (math) or `<amount> <from symbol> =`
(units), a `Copy` button (copies the result as shown, minus thousands commas; same behavior as the dictionary card's Copy), and
the footer `Calculated on this computer` (math) or, for units, up to 3 outlined chips with `others` (activating one copies it) and
the footer `Also: tap one to copy it`. Enter with the card first copies the result. Key `drawer-calculator` (b, default true),
row `Calculator in search`, subtitle `Answers math and unit conversions. Nothing is sent online.` in Settings › App drawer after
`Dictionary in search`.

## Common rules for sections 2-6

- Each section has a header like `Settings` and at most 3 rows, built with the drawer's own row helpers (`_resultRow`,
  `_resultIcon`, `reuse`) so they look, reuse, navigate by keyboard and close the drawer like today's rows.
- The data for a section comes from a provider in **`features/drawerScopes.js`** (new): one small class per scope with
  `enable()`, `disable()` and `match(query)` → plain row data `{key, title, subtitle, icon, trailing?, activate}`. Pure helpers live
  in `lib/drawerScopes.js` and are unit-tested in `tools/drawer-scopes-test.js`. `features/appDrawer.js` only calls the providers
  inside `_renderResults` and turns row data into rows.
- Matching is case-insensitive and ignores accents (`café` = `cafe`). The query is `this._entry.get_text()` trimmed.
- **Minimum length** (in characters, `Array.from`): clipboard, notes and downloads 3; shortcuts and desks 2.
- Times: `relativeTime(thenMs, nowMs)` in `lib/drawerScopes.js`: `just now` (< 1 min), `<n> min ago` (< 60 min), `<n> hr ago`
  (< 24 h, same calendar day or not), `yesterday` (previous calendar day), `<n> days ago` (< 7 days), else the date as `Dec 3`
  (or `Dec 3, 2025` in another year).
- **Keys.** `drawer-search-personal` (b, default true), one row in Settings › App drawer after `Calculator in search`:
  `Clipboard, notes and downloads in search`, subtitle `Shows matches from your clipboard history, notes and recent downloads`.
  When off, sections 2, 3 and 5 never show. Shortcuts and desks have no key.

## 2. Clipboard

Source: `getClipboardEntries()` (`features/clipboard.js`; pinned first, then recent; sensitive entries are already left out).
Show nothing while `clipboardHistoryEnabled()` is false or the session is locked. **Passwords never appear**: besides the
exporter's filter, drop any entry with `sensitive` set or `isClipboardSecret(entry.text)` true.
Clipboard rows match the first 4,000 characters of an entry.
- Matches: text entries whose text contains the query; `file`/`files` entries whose file names contain it. Images never match.
- Order: pinned entries first, then newest `copiedAt`. Up to 3.
- Row: icon by type (the clipboard popup's type icons), title = first non-empty line of the text (ellipsized by the row) or the
  file name (`<name> and <n> more` for several files), subtitle `Copied <relativeTime>`.
- Activate: `copyClipboardEntry(entry)` and close the drawer.

## 3. Notes

Source: `desktopStore()` (`lib/desktopStore.js`), loaded once with `await store.load()` when the provider is enabled; follow
`watchNotes`. Notes are `store.notes.notes` (`{id, title, text, checklist, updated}`).
No note rows while Desktop widgets are off (the note can't open).
- Matches: title, text and checklist item texts contain the query. Up to 3, newest `updated` first.
- Row: icon `andromeda-quick-note-symbolic`, title = the note's title, else its first non-empty line, else `Untitled note`;
  subtitle `Edited <relativeTime>`.
- Activate: close the drawer, then `editNote(store, id)` (`lib/widgets/noteViews.js:90`).

## 4. Keyboard shortcuts

Source: `SHORTCUT_GROUPS` (`lib/shortcutCatalog.js`), the user's current bindings read with a `Gio.Settings` per schema (only
schemas that exist), refreshed on `changed`. Rows with no binding (empty or `disabled`) are left out. Custom shortcuts are not
included.
- Matching: drop the words `shortcut`, `shortcuts`, `keyboard`, `key`, `keys` from the query; nothing left → no section. Every
  remaining word must be a prefix of a word in the row's title or subtitle. Up to 3, in catalog order.
- Row: icon `andromeda-keyboard-symbolic`, title = the row's title, no subtitle, trailing keycaps of the **first** accelerator
  as the user has it (a changed binding shows the new keys). `acceleratorLabel(accel)` in `lib/drawerScopes.js` →
  `['Super', 'Shift', 'S']`: modifiers in the order Super, Ctrl, Alt, Shift; key names as GNOME shows them (`Print`, `Page Up`,
  `Space`, `Left`, single letters upper-case). Keycaps use the Settings keycap look (small rounded chips).
- Activate: open Andromeda Settings on the Keyboard shortcuts page (as `_openSetting` does for
  `{page: 'keyboard', id: 'keyboard-shortcuts'}`).

## 5. Downloads

Source: Stash's recent list, the `tote-recent` key (`<type>:<addedSeconds>:<file://uri>`, types `screenshot`, `recording`,
`download`). Parse it with a pure `parseRecents(strv)` in `lib/drawerScopes.js` (same pattern as `features/tote.js:791`).
Leave out files that no longer exist (check when matching, async, cancelled on the next query).
- Matches: the file name contains the query. Up to 3, newest first.
- Row: the file's themed icon, title = file name, subtitle `Downloaded <relativeTime> · <size>` (size with `GLib.format_size`),
  `Saved from Screenshot · <relativeTime>` or `Saved from Screen recording · <relativeTime>`. Trailing button `Show in folder`
  (icon `folder-open-symbolic`, accessible name `Show in folder`) that calls FileManager1 `ShowItems` as `features/tote.js:1643` does
  and closes the drawer.
- Activate: open the file with its default app (`Gio.AppInfo.launch_default_for_uri`) and close the drawer.

## 6. Desks

Source: `global.workspace_manager`, names from `deskName(settings, index)` (`lib/desksSettings.js:17`), windows per desk as the
drawer's window search lists them (skip-taskbar and other non-search windows left out).
- Matching: a desk matches when its name contains the query; otherwise when an app name of a window on it does. Up to 3, in desk
  order. The query `desk` or `desks` alone lists every desk (no cap).
- Row: icon `andromeda-desks-symbolic`, title = the desk name; subtitle `Desk <n> · <apps>` when matched by an app (up to 3 distinct
  app names, comma separated), otherwise `Desk <n> · <count> windows` (`1 window`, `No windows` when empty). The current desk has a
  trailing `object-select-symbolic` check and accessible name `<name>, current desk`.
- Activate: switch to that desk (`workspace.activate(global.get_current_time())`, as `lib/shellActions.js:184` does) and close the
  drawer. Activating the current desk only closes the drawer.

## Probe steps

Add to `tools/probe/coverage.json`:
- `drawerCalculator`: `15% of 240` → card `36` + Copy copies `36`; `5 ft in cm` → `152.4 cm` with three chips; `2026` → no card.
- `drawerClipboardNotes`: seeded clipboard entries (one marked sensitive with the KeePassXC marker) and two notes; `inv` shows the
  matching clipboard and note rows, the password never; activating a note opens it on the desktop.
- `drawerShortcuts`: `screenshot shortcut` lists `Screenshot` with the current keys; a changed binding shows new keys.
- `drawerDownloadsDesks`: seeded `tote-recent` with an existing and a missing file → only the existing one, `Show in folder` works;
  a named desk matches by name and by app name; `desks` lists all with the current one checked; activating switches desk.

All at scale 1, 1.667 and 2 and Large Text; screenshots light + dark in `PROBE_MODE=shots`.

## Known limits

- Clipboard rows copy; they don't paste into the app you were in (the drawer has no target).
- Downloads come from Stash's recent list (24 hours, 50 items); older files show in Files results instead.
- Keyboard shortcuts list the catalog's shortcuts, not custom ones.
- A pin whose text is later copied from a password manager becomes a password row and, like every password row, is not saved:
  it is gone after the next login.
- With Web suggestions on, a half-typed calculation (`=1000 +`) goes to the suggestion engine like any other typed text.
- Enter pressed before a Stash-only download match finishes its file check can fall back to Web Search.
- The four scope probe steps are keyed to their own files, not `features/appDrawer.js` (that would push `settingsDrawer` out of the
  probe time budget); a drawer-only change runs them in the sweep. In a shared lane, Nautilus started by an earlier search can
  hold `FileManager1` and time out `drawerDownloadsDesks`.
