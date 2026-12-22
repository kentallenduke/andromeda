# 155 Drawer mic, Dictation intro and translate in search

User, 2026-12-21: lifted the feature freeze for three items: a mic in the app drawer search box that dictates into it, translate in
drawer search, and recognizing the spoken language at the drawer mic. Mockups approved as drawn ("do what you recommend"):
https://claude.ai/artifact/HpDW7YaTMkJmKdEoRv4SYW. Match the look, not the mockup's pixel numbers; real sizes below.

Googlebook reference (CL3B.260622.286.R2 launcher): the all-apps search bar has a mic (`mic_icon`, Voice search) at its end; on desktop
the Lens button beside it is hidden. Its mic hands off to Google's voice search. Andromeda's mic runs Dictation (spec 103) into the box.

Also in this spec (user, same day): Dictation is labeled **Beta**, not Experimental, everywhere (part D).

Parts land as separate commits on one branch, in order A, B, C, D (D may ride with A). Each part gets its own review and probe.

## A. The mic in the search box

**Look.** A `St.Button`, style class `andromeda-drawer-mic`, in the search entry's secondary slot (the `St.Widget` with a `BinLayout`
that holds `_clearIcon`, `features/appDrawer.js` around line 859). Same size, padding, radius and hover/active fills as
`andromeda-drawer-clear`; icon `andromeda-microphone-symbolic`, `icon_size` 24 like the clear icon. `accessible_name` `Dictate`,
`Stop dictating` while recording. While recording it is `checked`: background `-st-accent-color`, icon `-st-accent-fg-color`.
The mic shows while the entry is empty; the ✕ shows once it holds text (the mic hides then). Never both.

**When it shows.** Always while the drawer shows its search box, whether Dictation is on or off. Not on the lock or login screen
(the drawer isn't there).

**Clicking it with Dictation on** (`dictationAvailable()` true): it starts field dictation into the search box, as Glint's prompt
mic does (`startFieldDictation`, `features/magicPointerOverlay.js` around lines 816-870 and 909). The drawer registers a dictation
field while it is open (`setDictationField` on open, `clearDictationField` on close and in `disable()`):
- `monitor`: the drawer's monitor; `finishActor`: the mic; `ready`: the drawer is open, not closing, and the entry is mapped.
- `ownsGrab`: true while the drawer's own grab is the active one.
- `beforeCaret` / `insert`: as Glint's (insert at the cursor, replacing a selection, cursor after the inserted text). The entry's
  normal text-changed path then runs the search, so results follow the dictated words.
- `recording(active)`: focuses the entry, sets `checked` and the accessible name.

**The drawer stays open while Dictation listens.** Dictation's pill pushes its own modal (`features/speechFeature.js`
`_grabPill`), which revokes the drawer's grab. `_onGrabRevoked` must not close the drawer while that pill grab is active; when the
pill's grab is popped, the drawer's grab is active again and key focus returns to the entry. Esc while listening cancels the
dictation only (the pill takes it); the drawer stays open with its text unchanged. The next Esc does what Esc does in the drawer today: it clears the text if there is any, else closes the drawer.

**Shortcut.** The Dictation shortcut (Super+D by default) also dictates into the search box while the drawer is open, including
when the drawer is open over the overview (allow the keybinding in `Shell.ActionMode.OVERVIEW` while the drawer's field is set,
and restore the previous modes when it is cleared). With text in the box (no mic shown) the shortcut still works.

**Clicking it with Dictation off** (`rambler-enabled` false, or Dictation not running): the drawer closes with its normal motion
and the Dictation intro (A2) opens on the same monitor.

## A2. Dictation intro card

New module `features/dictationIntro.js`. It looks like first-run setup's Dictation page (`setup/setupDialog.js`, page `dictation`;
its CSS and illustration): same card size, radius, padding, type sizes, icon circle (`andromeda-microphone-symbolic`), release tag,
step dots at the top right, buttons, and the `dictation` scene from `setup/illustrations.js` running on the right. Reuse those
classes and the scene; don't copy them. It opens centered on the monitor over a shade (setup's), takes a modal grab, and follows
light/dark and accent like setup. One instance at a time; destroyed in `disable()`.

Three steps (dots: 3):

1. **Dictation** (tag `Beta`).
   Body: `Talk instead of typing. Tap the mic in search, or hold Super+D in any text field, and clean text is typed for you.`
   (use the real shortcut label from `dictationShortcutLabel()`; if it is empty, drop `, or hold … field,`).
   A row `Language you speak` with a drop-down of Dictation's languages (same names and order as the Language row in Settings),
   set to the current `rambler-language`.
   Note: `Speech is turned into text on this computer and never sent anywhere. Turning it on downloads the speech engine, about 320 MB (about 830 MB for other languages).`
   Buttons: `No thanks` (outlined) and `Turn on` (filled, initial focus).
   Turn on: writes `rambler-language` if changed, then `rambler-enabled` true, and goes to step 2.
2. **Getting Dictation ready.** Body `Downloading the speech engine.`, a progress bar from Dictation's model status
   (`RamblerFeature._modelStatus`, `['installing', percent]`), and under it `<n> of <total> MB` when sizes are known, otherwise
   `<percent>%`. Note: `You can close this. Dictation finishes in the background and tells you when it's ready.`
   Buttons: `Close` (outlined) and `Next` (filled, insensitive until ready). When the status turns ready, go to step 3 by itself.
   If it is already ready when step 2 would open, skip straight to step 3.
   On failure: title `Couldn't get Dictation ready`, body the same message Settings shows for that status, buttons `Close` and
   `Try again` (runs the same retry as Settings' status row).
3. **Try it.** Body `Tap the mic in the search box and talk. Press Enter to type it, or Esc to cancel.` (Part C adds a switch row
   here.) Button: `Done` (filled). Done closes the card and reopens the drawer on that monitor with the cursor in the search box.

Esc, `No thanks`, `Close` and a click on the shade close the card. Closing during step 2 leaves the download running; Dictation's
existing one-time "ready" notice still appears. Nothing is written before Turn on.

## B. Translate in search

**Pure module** `lib/translateQuery.js` (unit-tested in `tools/translate-query-test.js`, run by `tools/run-unit-tests.sh`):
- `TRANSLATE_LANGUAGES`: `[code, English name, ...other names]` for: Arabic `ar`, Bengali `bn`, Chinese `zh-CN` (also
  `Simplified Chinese`, `中文`), Traditional Chinese `zh-TW`, Czech `cs`, Danish `da`, Dutch `nl` (`Nederlands`), English `en`,
  Finnish `fi`, French `fr` (`Français`, `Francais`), German `de` (`Deutsch`), Greek `el`, Hebrew `iw`, Hindi `hi`, Hungarian
  `hu`, Indonesian `id`, Italian `it` (`Italiano`), Japanese `ja` (`日本語`), Korean `ko`, Norwegian `no`, Persian `fa`, Polish
  `pl`, Portuguese `pt` (`Português`, `Portugues`), Romanian `ro`, Russian `ru`, Spanish `es` (`Español`, `Espanol`), Swedish `sv`,
  Thai `th`, Turkish `tr`, Ukrainian `uk`, Vietnamese `vi`. Names match case-insensitively.
- `parseTranslateQuery(query, {fallbackTarget})` → `{text, target: {code, name}}` or `null`. Accepts, after trimming and collapsing
  spaces, `translate <text> to <language>`, `translate <text> into <language>`, `translate <text> in <language>` and
  `translate <text>` (target `fallbackTarget`).
  `<text>` may be quoted with `"…"`, `“…”` or `'…'`; quotes are removed. After `to`/`into`, `<language>` must be in the list, else
  the query is not a translate query (`translate x to mars` → `null`), unless a later ` in <language>` names one
  (`translate the book to read in french`). ` in ` counts only when a listed language follows, so `translate I live in Paris`
  translates the whole text (Rev 2026-12-21, user report: `translate van in chinese` came back English → English).
  Empty text → `null`. Text longer than 500 characters → `null`. `translate` alone, `translate to spanish` or
  `translate in spanish` → `null`.
  Without `translate`, a quoted text followed by ` in `, ` to ` or ` into ` and a listed language is a translate query too
  (`'van' in chinese`, `"good morning" to Spanish`; Rev 2026-12-21, user). Unquoted (`made in japan`) or an unknown language stays
  an ordinary search. With translate on, a query that starts with `"`, `“` or `'` skips online suggestions, like an incomplete
  `translate …`, so a half-typed `'van' in chi` is never sent.
  The card and row icon is `icons/andromeda-translate-symbolic.svg`, filled Material Symbols `outlined/translate` (Rev 2026-12-21:
  the hand-drawn stroke glyph rendered faint and broken).
- `uiTranslateTarget(languageNames = GLib.get_language_names())`: the first system language whose base code is in the list,
  else English.
- `googleTranslateUrl(text, target, source = 'auto')` →
  `https://translate.google.com/?sl=<source>&tl=<target>&text=<encodeURIComponent(text)>&op=translate`.
- `translateRequest(text, target)` → `{system, input, schema}` for `complete()` in `lib/localModel.js`. System:
  `Translate the user's text into <targetName>. Reply with JSON only: {"translation": the translation, "source": the English name of the text's language}. Keep names, numbers and formatting. Never add notes.`
  Schema: object with required string `translation` and string `source`.
  For a target not written in Latin letters (Arabic, Bengali, both Chinese, Greek, Hebrew, Hindi, Japanese, Korean, Persian,
  Russian, Thai, Ukrainian) the prompt and schema also ask for `reading`: the translation in Latin letters, as pronounced
  (Rev 2026-12-21 b, user report: `translate van into chinese` showed only glyphs).
- `cleanTranslation(result)` → `{translation, source, reading}` or `null` (`reading` is `null` when missing, not in Latin letters,
  the same as the translation or over 2000 characters; that never drops the translation): trims, drops wrapping quotes, rejects empty answers and
  answers over 2000 characters; `source` is mapped to a list name or `null`.

**Key** `drawer-translate` (b, default true), row `Translate in search`, subtitle
`Translates "translate … to …" with your local model, or opens Google Translate`, in Settings › App drawer after
`Dictionary in search`.

**In the drawer**, when the key is on and the query parses, results gain one translate item first, above the dictionary card and
Web Search (same section spacing as the dictionary card):

- **Card (local model ready).** When `loopbackModelReady(settings)`: wait 300 ms after the last keystroke, then ask the loopback
  model with `complete()` (`seconds` 60: a cold load took 9.1 s on the user's laptop; loopback only: never a remote server), cancelled when the query changes (a repeat of the same query keeps it running), on close and
  in `disable()`. Model choice as in `features/glintActions.js` (`findServer` loopback only, `listModels`, `pickModel`).
  While waiting, the card shows `Translating…` in the headline place, with the target line, a 24 px stock spinner at the end of
  the header, and the buttons: `Copy` dimmed and inactive, `Open in Google Translate` active, so a slow model load never
  blocks the user (Rev 2026-12-21 b, user). Enter while waiting still queues a copy. A `reading` shows between the headline and
  the languages (12 pt, at most 6 lines); Copy never includes it. The finished card has the
  dictionary card's shape (`features/drawerDictionary.js` `DrawerDictionaryCard`): translate icon in the icon circle
  (`andromeda-translate-symbolic` in `icons/`, Material Symbols `outlined/translate` like the other Andromeda glyphs), the translation as headline (wraps, at
  most 6 lines, then ellipsized), under it `<Source> → <Target>` (`Translation` alone when the source is unknown), then the
  original text as the accent subheading, a `Copy` button (copies the translation; same behavior as the dictionary card's Copy),
  an outlined `Open in Google Translate` button (opens `googleTranslateUrl` and closes the drawer), and the footer
  `Your local model · on this computer`.
- **Row (no local model, or the model failed or timed out).** A section titled `Translate` with one row: translate icon,
  title `Translate “<text>” to <Target>` (text ellipsized at 40 characters), subtitle `Opens Google Translate in your browser`, an
  open-arrow icon at the end. Activating it opens `googleTranslateUrl(text, target)` and closes the drawer. When no local model is
  set up at all (not after a failure), a small centered note under the drawer's results:
  `Set up a local model in Settings to see translations here`. **Replaced by part F.**
- Nothing is sent anywhere while typing: the model is loopback only and the Google row only opens on activation.
- Keyboard: the translate item takes part in arrow-key and Enter navigation like the dictionary card and rows. Enter on a query
  whose first item is the card copies the translation (as the dictionary card's default action does).

## C. Recognizing the spoken language at the drawer mic

**Key** `rambler-detect-language` (b, default false). Settings › Dictation row under Language:
title `Recognize other languages in search`, subtitle
`The mic in the app drawer hears any Dictation language. Downloads a larger model (about 830 MB)`; insensitive while Dictation is
off, like Language. The intro's step 3 gets the same switch as a row, subtitle
`For translating: any Dictation language. Downloads a larger model (about 830 MB)`.

**When on:** the multilingual model (`whisper-large-v3-turbo-int8-ov`) is downloaded if missing (progress in Settings' status row as
today). Dictation started **from the drawer** (its mic or the shortcut while the drawer is open) transcribes with that model
without a forced language; the helper returns the detected language with the text (`WhisperDecodedResults.language`, one bare code, openvino_genai
2026.5 in the Dictation venv). Cleanup uses the detected language's rules when Dictation has them, else none. Dictation anywhere
else keeps the chosen language and model. With a non-English Dictation language the larger model is already there, so the switch
only turns detection on. Idle stop and memory limits follow the multilingual model's (`lib/ramblerHelper.js` `helperOptions`).

**In the drawer:** when the detected language is not the UI language (`uiTranslateTarget`) and is in `TRANSLATE_LANGUAGES`, the
dictated text goes into the box as usual and the translate item shows without typing `translate`: target = UI language, source =
the detected language, plus a chip `Heard <Language>` above the original text in the card (row: title
`Translate “<text>” to <Target>`, as in B). Typing over the text drops it back to normal search. When the detected language is the
UI language, nothing extra shows. Typed text is never language-detected.

## D. Dictation is Beta

Every user-facing `Experimental` that refers to Dictation becomes `Beta`: setup's Dictation release tag (`setup/setupDialog.js`),
Settings' Dictation group text (`Beta. Speech is turned into text on this device.`), the Dictation tip's tag and body in `tips/`
(`It's in Beta and off until you turn it on in Settings.`), README's feature table and FAQ if they say it. The add-on page's
Experimental tag and its footnote stay (they are about add-ons).

## E. Hear the translation (user, 2026-12-21: lifted the freeze for this one item, "yes, natural voices")

A speaker button on the finished translate **card** says the translation aloud with a natural voice that runs on this computer.
Nothing is downloaded before the user presses Download, and no text leaves the computer. Not on the Google row, not elsewhere.

**Voices.** Engine `sherpa-onnx` + `sherpa-onnx-core` 2.0.4 from PyPI (Apache-2.0), hash-pinned, installed with
`pip install --no-deps --target`; no venv, no numpy. Packs, from the k2-fsa/sherpa-onnx `tts-models` GitHub release:

| Pack | Languages (codes in `TRANSLATE_LANGUAGES`) | Archive, bytes, SHA-256 | Synthesis |
|---|---|---|---|
| `supertonic` | ar cs da nl en fi fr de el hi hu id it ja ko pl pt ro ru es sv tr uk vi | `sherpa-onnx-supertonic-3-tts-int8-2026-05-11.tar.bz2`, 128774318, `82fa96f91c4ef8abaae3a14a3f4153facf88bed821d1f7331cec2700f432c427` | `GenerationConfig` sid 1, num_steps 8, speed 0.9, `extra` assigned whole as `{'lang': code}` (setting one key is lost: the binding returns a copy, and every language is then read as English) |
| `kokoro` | zh-CN zh-TW | `kokoro-int8-multi-lang-v1_1.tar.bz2`, 147052523, `259c9c8bc906d6078e4e0570421885dabb68b539c2f970fcbb890a58eeaf3e9c` | sid 3, speed 0.9, lexicon `lexicon-us-en.txt,lexicon-zh.txt`, data_dir `espeak-ng-data` |

Both: `num_threads` = min(4, CPU count), provider `cpu`. No voice exists for bn, iw, no, fa and th: those cards have no button.
Supertonic 3's weights are OpenRAIL-M and Kokoro's Apache-2.0; both are downloaded by the user, never shipped. `NOTICE.md` names
all three with their licenses.

**On disk** `$XDG_DATA_HOME/andromeda/voices/`: `engine/`, `supertonic/`, `kokoro/`, `.lock`, and `.partial-*` staging. A folder
exists under its final name only when complete (staging, then rename). Uninstall removes `andromeda/voices`.

**Helper** `andromeda-voice.py` (system `python3 -I -B`; stdout is JSON lines only; adds `engine/` to `sys.path`):
- `prepare <pack>`: takes `.lock` (non-blocking; held → error `busy`), checks free space (600 MB, else `no-space`), installs the
  engine when a child `python3` can't import it (so a system Python upgrade repairs itself), then downloads the pack: size and
  SHA-256 checked before `tarfile` extraction with `filter='data'`, archive deleted after. Emits
  `{"event":"progress","value":0..1}` (at most 10 per second; engine = first 10 %, download to 97 %, extraction the rest), then
  `{"event":"ready"}` or `{"event":"error","code":…}` with `no-network`, `no-space`, `busy` or `download-failed`. SIGTERM and every
  failure remove the staging folder; stale `.partial-*` are removed once the lock is held.
- `speak <pack>`: loads the model, then reads JSON lines `{"id":n,"text":…,"lang":…}` until EOF. Text is split after
  `. ! ? …` before a space, `。 ！ ？` and newlines (`3.14` stays whole), each piece synthesized in turn and played through GStreamer
  (`appsrc ! audioconvert ! audioresample ! pipewiresink`, S16LE mono at the model's rate, `application.name` `Andromeda`), so sound
  starts after the first piece. Emits `playing` (id) when sound starts, `done` (id) when it ends, `error` (id, `voice-failed`), or
  `error` `not-installed` when the engine or pack can't load. The last text's audio is kept, so a replay starts at once.
  EOF or SIGTERM ends it at once.

**Shell** `lib/translationVoice.js`: pure `voicePack(code)` (pack or `null`), `voiceDownloadSize(...)`, message strings, and the
`TranslationVoice` class the drawer feature owns (created in `enable()`, destroyed in `disable()`). It owns at most one `prepare`
and one `speak` process. A download keeps going when the query changes or the drawer closes; `disable()` stops it. The `speak`
process ends when the card's search is cancelled (query change, drawer close) and in `disable()`.

**Button** in the card header's end slot (where the spinner was): 40 x 40, radius 20, icon `audio-volume-high-symbolic` 20 px,
hover/focus/active fills like `andromeda-drawer-translate-open`, `accessible_name` `Listen`. It is the first button after the card
in keyboard order and Space/Enter work on it.
- Press with the voice there: an 18 px stock spinner replaces the icon until `playing`; while playing the button is `checked`
  (background `-st-accent-color`, icon `-st-accent-fg-color`, name `Stop`); pressing again stops. The drawer stays open.
- Press without the voice: a row opens between the original text and the buttons. Text
  `Listening needs a voice for ${language}, about ${size} MB. It stays on this computer.` and a filled `Download` button that takes
  focus. Size is what is missing: engine 17, supertonic 129, kokoro 147. Pressing the speaker again closes the row.
- While downloading: `Downloading the voice… ${percent}%` and a `Cancel` button. When ready the row closes and, if this card is
  still showing, the translation plays.
- Errors: `Couldn't download the voice. Check your connection and try again.` (`no-network`, `download-failed`),
  `There isn't enough free space for the voice.` (`no-space`), `Another download is running. Try again in a moment.` (`busy`), each with
  `Try again`. `voice-failed`: `Couldn't play the translation.`, no button. `not-installed` shows the download row.
- The Traditional Chinese row says `Chinese`, since both use one voice.

**Settings › App drawer**, after `Translate in search`: row `Translation voices`, subtitle `Downloaded voices use ${size} MB`, suffix
button `Remove` (no confirmation: they can be downloaded again). Shown only when `voices/` holds a pack. Removing takes `.lock`
first and deletes `voices/` contents. In `lib/settingsIndex.js` too.

**Measured 2026-12-21 on the user's laptop:** a word is ready in about 0.25 s (Chinese 0.5 s) after a 0.3 s (Chinese 1.2 s) load; Whisper
read back 98.8 % of 16 short words and phrases in 10 languages correctly (90 % while the language was not reaching the voice).

## Probe steps

Add to `tools/probe/coverage.json` with the files they cover:
- `drawerMic`: empty box shows the mic and no ✕; typing shows ✕ and hides the mic; with a fake Dictation field session (the
  probe's existing dictation fixture), clicking the mic starts it, the drawer stays open while the pill holds its grab, inserted
  text lands in the box and changes results, Esc cancels and leaves the drawer open with focus in the entry. With Dictation off,
  clicking the mic closes the drawer and opens the intro.
- `dictationIntro`: steps 1-3 with a stubbed model status (installing 45 → ready), No thanks writes nothing, Turn on writes the
  keys, Done reopens the drawer with focus in the box. Screenshots light + dark in `PROBE_MODE=shots`.
- `drawerTranslate`: `translate good morning to spanish` with a stubbed loopback model → card with translation and Copy; with the
  model unavailable → the Google row; `translate x to mars` → neither.
- `drawerMicDetect` (part C): a stubbed helper result `{text: 'buenos días', language: 'es'}` shows the translate item with
  `Heard Spanish`; `language: 'en'` shows none.
- `drawerTranslateVoice` (part E) with a fake helper script, never a download or sound: no voice → row and size; Download → percent →
  ready → playing (`checked`) → stop; error text and Try again; a Thai card has no button; closing the drawer ends `speak` but not
  `prepare`.

Every step at scale 1, 1.667 and 2 and with Large Text: the mic and ✕ never overlap the text, the intro card's text never clips
(sizes from labels), translate headline wraps.

## F. Finding the local model setup (user, 2026-12-22; polish under the freeze)

**Why.** The user typed `translate van into chinese` with no local model, got only the Google row and asked why translate wasn't
working on the device. Three causes, all fixed here:

1. The hint about the local model is centered text under *all* results, usually below the fold, and it can't be clicked.
2. In Settings the model rows show only while Glint's Assistant is `Local model`. With Gemini, ChatGPT or Claude chosen, nothing in
   Settings shows that a model can be downloaded, although translate, desk names, Tidy desks and Rewrite use it with any assistant.
3. A download that finishes after Settings is closed never reaches the drawer: only the Glint page, Glint setup, the local answer window and Drop-in set
   `local-model-ready`, so translate keeps showing the Google row.

Replaces: the "small centered note" in part B, and "All rows only when the local model is chosen" in spec 143. No new key, no
migration, and no change to which model or server translate uses (loopback only).

### F1. The hint in the drawer

- Remove `translate-note` (`features/appDrawer.js` around line 4667, `DrawerTranslate.note()`, `.andromeda-drawer-translate-note`).
- When `needsSetup` is true, the `Translate` section gets a second row directly under the Google row, key `translate-setup`:
  - icon `andromeda-settings-symbolic` in the same icon circle; no open-arrow at the end, because it stays on this computer;
  - title `Translate without the browser`;
  - subtitle `Set up a local model in Settings. What you translate stays on this computer`.
  Both labels wrap, as in the Google row; share that row's builder instead of copying it.
- Activating it closes the drawer and opens Settings on `glint/glint-local-status`, through `_openSetting()`.
- The Google row stays first and keeps Enter. The new row is next in arrow-key order.
- `needsSetup` also requires `canRunLocalModel()`: below 13 GiB of reported memory there is nothing to download, so no row. Read the
  memory once per enable, not on every keystroke.
- As today, no setup row after a failed or timed-out translation, or when a model name or server address is saved.

### F2. The rows in Settings

- **Glint page.** Move Model, Server address, the status row and the graphics driver row out of the main group into their own group
  under it, titled `Local model`, description
  `Used by Translate in search, desk names, Tidy desks and Rewrite in Drop-in, whichever assistant you choose`.
  The group shows with every assistant and with `Use Glint` off.
- Row visibility follows only `canRunLocalModel()`. Below the memory limit Server address stays (a server on another computer still
  works for Glint and desks) and Model and status hide, as today.
- **The remote server sentence has to stay true.** `Your selections are sent to <host>` is right only while Assistant is
  `Local model`. With another assistant the status row's title is `Connected to <host>` once connected, otherwise the normal status
  title, and the subtitle keeps `Desk suggestions and Tidy desks send window titles to <host>`. Update it when Assistant changes, without a second
  server check.
- **Appearance › Search results.** Directly under `Translate in search`, a row `Local model for Translate`, subtitle
  `Not set up. Translate opens Google Translate until then`, with a `Set up` button that goes to `glint/glint-local-status`
  (set `prefs-initial-page`; the open window follows it). It shows only while `drawer-translate` is on, `loopbackModelReady()` is
  false and `canRunLocalModel()` is true, and it updates live. If a server address is saved that isn't on this computer, the
  subtitle is `Translate only uses a model on this computer`.
- `Translate in search` gets the subtitle `Translates "translate … to …" on this computer with a local model, or opens Google Translate`
  (`prefsPages.js` and `lib/settingsIndex.js`).
- **Settings search** (window and drawer). The three `glint-local-*` entries lose `requiresLocalAssistant`; remove that field and
  `usesLocalAssistant` if nothing else uses them. `glint-local-status` gets the keywords `translate`, `translation`, `on device`,
  `local model`, `ai`, `rewrite` and `tidy desks`, so searching `translate` finds both the switch and the model.

### F3. A finished download counts right away

When a search parses as a translation and `needsSetup` is true, call `checkInstalledModelReady(settings, cancellable)` once per drawer
opening (it reads `installed.json`; it starts no server and sends nothing). If it returns true and the current query still shows the
setup row, run the search again so the card replaces both rows. That includes a query typed while the check ran: otherwise the rows
would stay until the next keystroke. Cancel it on close and in `disable()`. Rows show meanwhile; no spinner.

### F checks

- Unit, real imports only: search finds `glint-local-status` for `translate` with Assistant `gemini`. Update the visibility
  assertions in `tools/settings-index-test.js` (around lines 1363 and 1464) and the remote sentence for both kinds of assistant.
- Probe, in the existing `drawerTranslate` step: setup row present, second, and mapped; Enter still opens Google; activating the setup row sets
  `prefs-initial-page` to `glint/glint-local-status`; no setup row after a failure; a stubbed finished install turns the rows into
  the card without retyping. Replace the `translate-note` checks.
- Scale 1, 1.667 and 2, and Large Text: the setup row's subtitle wraps and never clips. Screenshots light and dark.
- By hand: Settings with Assistant on Gemini shows the group; `Set up` in Appearance lands on the status row.

### F known limits

- Someone who never wants a local model sees the setup row on each translate search. Turning off `Translate in search` removes both
  rows; there is no separate dismiss, because that would need a new key.
- A model server the user starts alone (Ollama, LM Studio) is still found only after opening the Glint page or Glint setup, or after
  Glint asks it something. The setup row leads to that page.
- Saving a model name or server address while the drawer shows a translate search leaves the setup row until the query changes.
  Opening Settings closes the drawer, so this takes a script or another program.

## Known limits

- A voice whose files are damaged on disk can't be repaired from the card: remove the voices in Settings, then download again.
- Locking the screen can stop a voice download if the drawer is disabled there; it starts over from Download.
- No voice for Bengali, Hebrew, Norwegian, Persian and Thai. A single short word can sound clipped or slightly off.
- The Googlebook's mic opens Google voice search; Andromeda's only dictates. There is no Lens button.
- Translation quality is the local model's. Without one, the drawer only offers Google Translate in the browser.
- Detection needs the 830 MB model and is drawer-only; a mixed sentence ("translate *buenos días* to English") is heard as one
  language.
- With English as the Dictation language, the first drawer dictation after other dictation loads the larger model (a few seconds
  more); the helper never keeps both models in memory.
- Like every drawer search, a translate query also goes to the GNOME search providers that are on (as typed text always has).
- Holding the mouse on the Google Translate row while changing the query with the keyboard can open the old text on release.
- A quoted target that is not a language (`translate "go to school" into "Mars"`) is read as part of the text.
- Tapping the drawer mic while the multilingual model downloads (detection on) can shorten the idle stop of a warm English helper
  once, so the next ordinary dictation reloads its model.
