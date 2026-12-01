# 106 — Dictionary in drawer search

User request (2026-11-30): "add a feature in the app drawer that bakes the dictionary in it. For example, if i
search 'what is ad-hoc,' it gives me a dictionary definition of it." Target: 1.0 Beta 4.

User choices (2026-11-30):
- **Source:** a bundled, offline copy of Open English WordNet 2025 (CC BY 4.0). Nothing is sent anywhere.
- **When:** always for an explicit cue ("what is X", "define X", …), and for a lone word that matches no app
  and no setting.
- **Look:** mockup **B**, a full answer card at the top of the results
  (canvas https://claude.ai/artifact/734rhN3ETJboRQ79fsqobm, boards "B · Full answer card", "B · Dark theme",
  "B · Lone word", "B · Many meanings").

Comparable behavior: ChromeOS launcher answer cards (definitions at the top of launcher search).

## A. Data file

One file, `data/dictionary/oewn-2025.bin`, committed to git (coordinator rule: one blob, not many small
files). It is generated, never hand-edited.

**Generator** `tools/gen-dictionary-data.py` (Python 3 standard library only, like `tools/gen-quick-insert-data.py`):
- `--source <english-wordnet-2025.xml.gz>` (the WN-LMF release asset `english-wordnet-2025.xml.gz` from
  https://github.com/globalwordnet/english-wordnet/releases/tag/2025-edition). It checks the sha256
  `9ca6d1dcb75f822fdd66617f7d9da48142ace38dd544d6ad5e2feca1674ad3fe` and refuses any other file. It never
  downloads anything itself.
- Output is byte-for-byte deterministic: sorted keys, gzip `mtime=0`, no file names in gzip headers. Running
  it twice gives the same file.
- Stream the XML with `iterparse` and clear elements as you go.

**What an entry keeps** (per headword):
- `w`: the written form as WordNet has it (`ad hoc`, `Ad hoc`, `US`).
- `i`: the first `<Pronunciation>` of the lemma (IPA without slashes), if any.
- `p`: a list of parts of speech, `[pos, total, senses]`. `pos` is `n`, `v`, `a`, `r`; satellite adjectives (`s`)
  merge into `a`. `total` is the number of senses of that part of speech. `senses` keeps only the **first 3** senses
  in WordNet order, each `[definition, example]`, with the synset's first `<Example>` or `""`.
  Parts of speech are ordered by `total`, highest first; ties go n, v, a, r.
- Irregular inflections: every `<Form writtenForm>` of a lemma becomes a redirect entry `{"r": "<base key>"}`
  unless that form is a headword in its own right.

**Key normalization** (shared with the JS side, same rules in both, unit-tested on the same table):
NFKC, lowercase, `’`/`‘` → `'`, `-`/`_`/`–` → space, runs of whitespace → one space, trim. Several headwords can
share a key (`US`, `us`); the key then holds a list of entries, lowercase-written ones first.

**File layout:**
- Bytes 0–7: magic `ANDICT1\n`. Bytes 8–11: uint32 little-endian length *L* of the index.
- Bytes 12…12+*L*: the index, UTF-8 JSON:
  `{"source": "Open English WordNet 2025", "license": "CC BY 4.0", "sha256": "<source sha256>", "chunks": [[firstKey, offset, length], …]}`.
  `offset` counts from the start of the file.
- Then the chunks: each one is its own gzip member holding a UTF-8 JSON object `{key: entry|[entries]|redirect}`, keys
  sorted, cut at key boundaries at about **64 KiB of JSON before compression**. A lookup reads the one chunk whose
  `firstKey` is the last one ≤ the key (binary search).
- Expected size: about 4–5.5 MB. Report the real size.

## B. Lookup (`lib/dictionary.js`)

Pure functions, exported and unit-tested:
- `normalizeKey(text)`: the rules in A.
- `parseDictionaryQuery(text)` → `{term, explicit}` or `null`.
  - Trim, collapse spaces, drop trailing `?`, `!`, `.`; match cues case-insensitively.
  - Explicit cues, prefix: `what is`, `what's`, `whats`, `what are`, `define`, `definition of`, `meaning of`,
    `dictionary`. Circumfix: `what does X mean`, `what do X mean`. Suffix: `X meaning`, `X definition`, `X define`.
  - After a cue, drop one leading `a `, `an ` or `the `.
  - The term must be 1–4 space-delimited words, at most 40 characters, made only of letters, digits, spaces, `'`,
    `-` and `.`; otherwise `null`. Keep the typed case and punctuation for looking up the written form.
  - No cue: a single word (no spaces) of 2+ letters, letters plus internal `-` or `'` → `{term, explicit: false}`.
    Anything else is `null`.
- `candidateKeys(term)`: the normalized term first, then WordNet-style suffix rules (nouns `s`, `ses→s`, `xes→x`,
  `zes→z`, `ches→ch`, `shes→sh`, `men→man`, `ies→y`; verbs `s`, `ies→y`, `es→e`, `es`, `ed→e`, `ed`, `ing→e`,
  `ing`; adjectives `er`, `est`, `er→e`, `est→e`), without duplicates, each at least 2 characters.

`export class Dictionary`:
- `constructor(path)` stores the path only. **Nothing is read in `enable()`, at login or when the drawer opens**:
  the file is opened on the first `lookup()`.
- `async lookup(term, cancellable)` → `{word, ipa, parts: [{pos, total, senses: [{definition, example}]}]}` or
  `null`. Try each candidate key in order and follow at most one redirect. Prefer an exact `w` match, then a
  case-insensitive match with the same punctuation, then a normalized match, then the first lowercase-written
  variant. Drop parts with an unknown part of speech or no senses. An entry with no valid parts is bad data.
- I/O is async Gio only: `Gio.File.read_async`, `seek` on the `Gio.FileInputStream`, `read_bytes_async`; inflate
  through `Gio.ZlibDecompressor({format: Gio.ZlibCompressorFormat.GZIP})` with `Gio.ConverterInputStream` over a
  `Gio.MemoryInputStream`, read async. Never a sync read or `load_contents` of the whole file on the main thread.
- Caches: the parsed index for the session, plus the 4 most recently used parsed chunks (LRU). `trim()` drops the
  chunks and keeps the index; `destroy()` drops everything and cancels pending reads.
- A missing or bad file (wrong magic, bad JSON, gzip error): `console.warn` once, then every lookup returns `null`
  for the rest of the session. A canceled lookup resolves `null` and logs nothing.

## C. The card (mockup B)

**When it shows:**
- Explicit cue and the lookup finds the term → the card is the **first** result, above Apps.
- Lone word (`explicit: false`) and the lookup finds it → the card shows only when the Apps section and the
  Settings section (Andromeda rows, Quick Settings rows, GNOME Settings panels) are both empty for that query.
  Providers such as Files don't block it. It is first.
- No hit → nothing (no "no definition" row).
- The lookup runs with the existing search debounce, cancels when the query changes, the drawer closes, the key
  turns off or the feature is disabled; a reply for a query that is no longer the rendered one is dropped.
  The card appearing late must not drop an open menu or the focused row (Rev 24 rules in spec 10 apply).

**Layout** (dp, light and dark, any scale, follows the result row rules of spec 10 Rev 13):
- No section header. The card sits 18 from the sheet's left and right like groups, radius 28 on all corners,
  padding 20 top, 24 sides, 16 bottom. Fill, hover, active and the 2 px focus ring are the same as
  `.andromeda-drawer-result` in each theme.
- Header row: 40 circle with a 24 `accessories-dictionary-symbolic` glyph, exactly like other symbolic result
  icons; 12 gap; the word at 19.5pt weight 500 `onSurface`, with the IPA under it (`/ɹʌn/`, 10.5pt
  `onSurfaceVariant`) only when the entry has one; then a **Copy** button at the end: a tonal pill 40 tall, radius
  20, padding 0 16, `secondaryContainer` fill, `onSecondaryContainer` text and an 18 `edit-copy-symbolic`, 8 gap,
  10.5pt weight 500.
- Each part of speech: a label (`noun`, `verb`, `adjective`, `adverb`) 10.5pt weight 600 in the accent
  (`primary`), 10 above it. Then up to 3 senses: a number column 14 wide in `onSurfaceVariant`, 10 gap, the
  definition 12pt `onSurface` that wraps (no ellipsis), and under it the example in curly quotes (“…”), 10.5pt
  italic `onSurfaceVariant`, only when there is one. 4 between senses. When `total > 3`: a `+ N more` line
  (N = total − 3), 10.5pt weight 500 accent, aligned with the definitions, not interactive.
- Footer: `Open English WordNet · offline`, 9pt `onSurfaceVariant`, 10 above it.
- Every height comes from the labels' preferred sizes (Large Text grows the card). The card reserves its full
  natural height for the available width, including padding. The section header below it uses the normal 16 top
  margin. Wrapped labels keep left alignment through CSS `text-align: left`. No `box-shadow` blur.
- In the search transition the card counts as a non-app row (fades as a whole pill over progress 0–0.4).

**Input:**
- The card is a focusable `St.Button`; its accessible name is `Definition of <word>: <first part of speech>,
  <first definition>`. The Copy button is its own focusable button (accessible name `Copy definition`).
  Keyboard order: card, Copy, then the next sections. Enter in the entry with the card first, a click on the card
  or on Copy all **copy** the definition; the drawer stays open. Entry Enter waits for an explicit definition
  before activating a provider result. A deferred card can copy only while enabled for the current rendered query.
- Copied text (CLIPBOARD), plain:
  ```
  ad hoc
  adjective
  1. often improvised or impromptu ("an ad hoc committee meeting")
  2. for or concerned with one specific purpose ("a coordinated policy instead of ad hoc decisions")
  adverb
  1. for one specific case ("they were appointed ad hoc")
  ```
  Only the senses shown are copied. After copying, the Copy label reads `Copied` for 1.5 s (a GLib timeout,
  removed on destroy and disable).

**Code placement:** the card actor, its copy text and its timer live in a new `features/drawerDictionary.js`;
`features/appDrawer.js` gets only a small hook (start/cancel the lookup with the query, insert the card first in
`_renderResults`, include it in keyboard order and the transition, call `trim()` when the drawer closes). Branch
`10-own-order` edits `appDrawer.js` in parallel; keep the diff there small and local.

## D. Setting, packaging, license

- Key `drawer-dictionary` (b, default `true`) in `schemas/`, with a prefs row on Appearance > Desktop layout
  after "Web suggestions in search": title "Dictionary in search", subtitle "Shows definitions from a built-in
  dictionary. Nothing is sent online.", `sensitive` bound the same way as its neighbors, plus its prefs search
  entry (spec 65 index). `changed::drawer-dictionary` turning off cancels the lookup, removes the card and calls
  `trim()`; turning on takes effect on the next query.
- Packaging: the file installs with the extension. Check that Meson's file list (`packaging/extension-files.py`
  through `helper/treehash.py`), the RPM `%files` and the stale-file prune (spec 93 Rev 5,
  `packaging/compile-schemas.py`) all include `data/dictionary/oewn-2025.bin`, and `tools/package-test.sh` passes.
- `NOTICE.md`: a third-party entry "Open English WordNet 2025", its URL, "Open English WordNet Community, derived
  from Princeton WordNet 3.0", license CC BY 4.0 with the license URL, and the Princeton WordNet 3.0 license text
  (the OEWN license requires keeping it). Andromeda has no About/licenses page in prefs; NOTICE.md is enough.

## E. Checks

- `tools/dictionary-test.js` (run by `tools/run-unit-tests.sh`):
  - `parseDictionaryQuery`: `what is ad-hoc` → `ad-hoc` explicit; `What's an API?` → `API`; `define running`;
    `serendipity meaning`; `what does ephemeral mean`; `define knock-down-and-drag-out` → one word;
    `serendipity` → lone; `open terminal` → null; a 5-word term → null.
  - `normalizeKey` table, identical to the generator's (generate the table once and test both sides on it).
  - `candidateKeys`: `geese` keeps `geese` first; `running`, `boxes`, `happier`.
  - Against the real file: `ad hoc` → 2 adjective senses (exact text above) then 1 adverb; `Ad-Hoc` and `ad_hoc`
    find it too; `geese` → `goose`; `ran` → `run`; `run` → verb first with total 41, noun 16 (OEWN 2025 counts);
    `serendipity` → IPA `ˌsɛ.ɹən.ˈdɪ.pɪ.ti`; `qwzxv` → null; a corrupt copy of the file → null with one warning.
  - Print the time of a cold first lookup and of a warm one.
- `python3 tools/gen-dictionary-data.py --source … --check` rebuilds in memory and fails if the committed file
  differs.
- Probe (`tools/probe/probe-ext/extension.js`, step `drawerDictionary`, listed in `tools/probe/coverage.json`
  under `drawer`): open the drawer, type `what is ad-hoc`, wait for results: the first result is the card, its
  text has `ad hoc`, `adjective`, `often improvised or impromptu`; Copy puts the text above on the clipboard and
  shows `Copied`; `serendipity` shows the card; `terminal` (an app matches) shows no card; with the key off, `what
  is ad-hoc` shows no card. Measure the first-lookup time and RSS before/after the first lookup and print them.
  At 1 and 1.6666667. `PROBE_MODE=shots`: `drawer-dictionary-light.png`, `drawer-dictionary-dark.png`.
- No `JS ERROR`, `CRITICAL` or `Can't update stage views` in the probe log.
