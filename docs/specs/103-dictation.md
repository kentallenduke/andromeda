# 103 Dictation (code name Rambler)

**Goal:** hold Super+D, talk the way you talk, let go, and clean text is typed into the focused field. This is
dictation only: it gives no answers and does no voice edits. It uses no LLM, plays no sounds and adds no new top-bar
icon. Googlebook's Gboard ships the same idea as "Rambler", which runs in the cloud with an on-device fallback. Ours is fully on-device and rule-based.
The UI name is **Dictation** (ChromeOS's word); "Rambler" is Google's brand and appears only in code and file names.

This spec follows `docs/postmortems/voice.md`: budget first, one revision in use before the next, and nothing
reaches stable unseen.

## Benchmark budget (Phase 0, superseded as the release gate by Rev 1)
Measure warm engine latency (ASR + cleanup) with `tools/rambler-bench/` on the user's own clips. The bench gate
requires every clip in `prompts.tsv`, including the scripted, free and silence rows. Warm numbers on the **laptop** decide.
- Release → insert p90 ≤ 1.0 s for clips ≤ 20 s. Add the bench engine p90 (ASR + cleanup) to the nested
  `dictationHold` probe's release→text time, then subtract the fake helper's 300 ms delay. Record both
  measured inputs in the table. The probe measures through the GTK4 entry's `changed` signal carrying the
  expected text, logs `dictation hold: release→text <n> ms`, and fails above 500 ms with the fake helper.
- Word error rate ≤ 8 %. At least 85 % of clips are exact or one word off after the rules.
- Helper peak RSS ≤ 800 MB. No slow shell frames while it transcribes (measured with the feature running).
- Silent and very short clips return empty: no Whisper hallucinations such as "Mirror, mirror".

| Machine | Engine / model | Cold load | Engine p50 / p90 (ASR + cleanup) | Probe release→text (includes 300 ms) | Release→insert p90 | WER | Rules OK | RSS |
|---|---|---|---|---|---|---|---|---|
| Laptop (Intel NPU) | _to measure_ | | | | | | | |
| Desktop (Strix Halo CPU) | _to measure_ | | | | | | | |

## Trigger
- Key `rambler-shortcut` (as), default `['<Super>d']` (free in GNOME and Andromeda; ChromeOS dictation is Search+D).
  `Main.wm.addKeybinding` with `Meta.KeyBindingFlags.IGNORE_AUTOREPEAT`, `Shell.ActionMode.NORMAL`, user mode only.
- **Hold** to talk. Capture opens on press. A press shorter than 300 ms is a **tap**: capture closes, its audio
  is discarded, and the pill shows "Hold Super+D and speak" (the real accelerator label).
- The cap is 30 s, one Whisper window. When it is reached, the hold finishes as if released.
- Escape, any pointer press, or a lost grab cancels: nothing is inserted and the pill just disappears.

## Hold and insert sequence
`Meta.KeyBindingFlags.TRIGGER_RELEASE` can't be used: it fires only if D comes up while Super is still down, and it
can't see Escape. The hold uses a modal grab, like stock `ui/switcherPopup.js`.
1. **Press handler, before any grab.** Record:
   - the focus window;
   - whether `Main.inputMethod.currentFocus` exists;
   - the surrounding text, when the IM has it;
   - the binding's modifier mask and the pressed keycode.
2. **Start.** Send `start` to the helper and show the pill. Then `Main.pushModal(pill, {actionMode: Shell.ActionMode.NONE})`.
   If the grab fails or is revoked, cancel.
3. **Handlers on the grab actor.** Use a `Clutter.KeyController` (or the actor's key signals):
   - `key-release` of the recorded keycode, or `modifier-change` leaving none of the recorded modifiers, means release;
   - Escape and any button press cancel;
   - right after the grab, check `global.get_pointer()` mods as `switcherPopup.js` does. If the modifiers are already
     up, release at once (it then counts as a tap if under 300 ms).
   - **Never** use a stage `captured-event` handler: under pushModal it was skipped and left Escape dead in spec 43.
4. **Release.** Send `stop` and `popModal` at once, so the app gets focus back while the pill shows "Writing…". From
   here the pill is a non-reactive plain `Main.uiGroup` child.
5. **Result** `{raw, text}`:
   - If the original window isn't focused or there was no IM focus at press, copy the text immediately through
     `copyPrivateText` in `features/clipboard.js`, which keeps it out of clipboard history. Show
     "Copied. Press Ctrl+V to paste." or, for terminals, "Copied. Press Ctrl+Shift+V to paste."
   - Start one 2 s deadline with the first safety check. It covers waiting for the shortcut's modifiers, IM focus,
     and the IM commit.
   - Wait up to 300 ms in 16 ms steps for `Main.inputMethod.currentFocus` using `waitForImFocus` in
     `lib/insertText.js`, which Quick Insert also uses (2026-12-14). If IM focus hasn't returned within 300 ms or the 2 s
     deadline expires at any point, copy the text and show the paste hint.
   - Before committing through the IM, check that the original window is focused, `Main.modalCount === 0`, and
     Super, Alt, Ctrl and Shift are all released. Dictation opts into `waitForSafeInput` to retry those checks
     in 16 ms steps until the deadline. The IM commit is Dictation's only insertion path.
   - **Terminals** (`isTerminal(window)`): newlines become spaces, so a spoken "new line" can't run a command.
   - **Joining existing text:** when the surrounding text is known and the character before the caret is not
     whitespace or an opening bracket, prepend a space. Start lowercase when the text before the caret ends
     mid-sentence (it doesn't end in `.`, `!`, `?` or a newline, and isn't empty).
6. The helper result times out after 10 s. Then show "Dictation didn't work. Try again." and respawn the helper.

Accepted cost: the app loses keyboard focus during the hold, as with Alt+Tab and Quick Insert. Fields that close when
they lose focus can't be dictated into.

## Pill
- **Placement:** Andromeda's bottom-center OSD slot on the focus window's monitor, using the same rule as
  `features/osd.js` `_position()`: centered, `BAR_HEIGHT + 12` above a bottom taskbar, else 48. Factor that rule into an
  exported helper rather than copying it. The pill never anchors to the caret (many targets report none) and never
  covers the line being written.
- **Measuring:** never call `get_preferred_*` on a uiGroup child outside layout (AGENTS.md). Size it through its layout
  manager and theme node, or place it with a constraint or layout.
- **Look:** like the OSD pill, OSD colors from `dynamicColor.js`.
  - 48 px CSS `min-height`, radius 24, padding 0 16 0 6.
  - A 36 px circle with a 18 px icon, then the label column (14 px 600 title, 12.5 px subtitle).
  - Width comes from the label's preferred size, so Large Text grows it. Position math is multiplied by `scale_factor`
    and rounded.
- **Three layouts:**
  1. **Listening:** a primary circle with `audio-input-microphone-symbolic`, a level meter of 12 bars, and the title
     "Listening" with the subtitle "Let go to type · Esc cancels". The pill turns "live" (primary circle, meter
     moving) only when the helper's `listening` event arrives. Before that, the circle is the quiet tile color.
     - The meter animates with `scale_y` on fixed-size bar actors, driven by the helper's `level` events at ≤ 10 Hz,
       never with per-frame inline styles (AGENTS: restyle cost).
  2. **Working:** a quiet circle with a spinner (`lib/` spinner if one exists, else a rotating symbolic), title
     "Writing…". It also covers a cold model load.
  3. **Message:** a quiet circle with an icon and one line, hidden after 2.5 s:
     - "Didn't catch that" (empty result, below the energy gate, or < 300 ms of audio)
     - "Hold Super+D and speak" (a tap)
     - "Microphone access is off" (`org.gnome.desktop.privacy disable-microphone`)
     - "Microphone is muted" (default source muted)
     - "No microphone found"
     - "Dictation is still downloading (43%)"
     - "Copied. Press Ctrl+V to paste."
     - "Copied. Press Ctrl+Shift+V to paste." (terminals)
     - "Dictation didn't work. Try again."
- On success the pill fades out (150 ms) with no "Typed" state. On Escape it disappears.
- **Motion:** in 150 ms ease-out (opacity, scale 0.95 → 1), out 100 ms. Skipped when `enable-animations` is off.
- **Fullscreen:** the pill still shows, because it is the only sign the mic is live. Hold
  `global.compositor.disable_unredirect()` for exactly as long as it is visible, and always pair it with
  `enable_unredirect()`, also in `disable()`.
- Accessible: `role: Atk.Role.STATUS`-like live label, with the title and subtitle as its accessible name.

## Privacy and audio
- Before `start`, JS checks `org.gnome.desktop.privacy disable-microphone` and whether the default source is muted
  or missing (Gvc, as stock `status/volume.js` does). If so, it shows the matching message and never starts capture.
- The capture stream exists **only from press to release** (no warm paused pipeline), so GNOME's own mic indicator
  and the mic LED show exactly while you talk. Its PipeWire `application.name` is "Dictation" and its
  `application.id` is `andromeda-dictation`.
- The system default input is used; v1 has no mic picker.
- Transcripts are never logged to the journal, probe logs or debug files. Errors are logged without text.

## Helper `andromeda-rambler.py`
- It follows the pattern of `magic-pointer-vision.py` and `lib/magicPointerVision.js`: Python, JSON lines on
  stdin/stdout. It is spawned through `lib/helperScope.js` `scopedCommand` with a **unique** unit name per spawn (a
  reused name cost 30 s in spec 43), `nice 10`, `MemoryHigh` 900M and `MemoryMax` 1200M.
- **Requests:** `{"cmd":"start","id":1}`, `{"cmd":"stop","id":1}`, `{"cmd":"cancel","id":1}`,
  `{"cmd":"status"}`, `{"cmd":"prepare"}`. The Shell increments the integer `id` for each hold. Stop and cancel
  apply only to the matching session.
- **Events:**
  - `{"event":"listening","id":1}`
  - `{"event":"level","id":1,"value":0.4}` (0–1, ≤ 10 Hz)
  - `{"event":"result","id":1,"raw":"…","text":"…","audio_ms":4200,"engine_ms":612,"device":"NPU"}`
  - Capture error `{"event":"error","id":1,"code":"no-mic"}`. `downloading` also includes `stage` and `progress` (0–1).
    The Shell ignores events from other captures and sends `cancel` with the current `id` before resetting on error.
  - `{"event":"ready","engine":"…","device":"…"}`
  - `{"event":"progress","stage":"model","value":0.43}` (stages `engine` and `model`, value 0–1)
  - Setup and status errors omit `id`, for example `{"event":"error","code":"engine-install-failed"}`.
- **Capture:** GStreamer `pipewiresrc` → `audioconvert` → `audioresample` → S16LE 16 kHz mono appsink. On `start`,
  take a shared, nonblocking lock for the model before checking its files or opening the mic. Audio can accumulate
  while the model loads. Setup waits for an exclusive lock, and the session releases its lock when it ends.
  `stop`, `cancel` and capture or model failures set the stream to NULL.
- **Gates before Whisper:** audio under 300 ms, or RMS under an energy floor (tuned on the bench's silent clips), returns
  an empty `text`.
- **Model:** it loads on the first `start` and is dropped after 5 min
  idle. The helper prunes `~/.cache/andromeda/rambler` to 2 GB on startup, after a model loads and when dropping the
  engine. Pruning removes the oldest files first and skips files modified in the past 60 s. Models download into
  `~/.local/share/andromeda/models/rambler/`. The download runs when
  `rambler-enabled` turns on, after the venv is ready. Progress is reported in `status`.
- **Cleanup:** `rambler_cleanup.py`, moved from `tools/rambler-bench/cleanup.py` (the bench imports it from the new
  place). Its tests move along with it.
- **Fake mode:** with `ANDROMEDA_RAMBLER_FAKE=<text>` the helper needs no audio, model or GStreamer. `start` answers
  `listening` and a few `level` events, and `stop` answers `result` with that text after 300 ms. All three events
  carry the session `id`. The probe and unit tests use it.

## Settings
- `rambler-enabled` (b, default false). Turning it on starts engine and model setup. One prefs group **Dictation** on the
  Keyboard (or closest) page holds the switch, the shortcut row (like the Quick Insert shortcut row) and a status line:
  "Installing speech engine…", "Downloading speech model 43%", "Ready", "Couldn't install the speech engine.",
  "Couldn't download the speech model." or "No internet connection." Retry is available for the last three statuses.
- One `lib/settingsIndex.js` entry with the keywords dictation, voice typing, speech, speech to text, talk, microphone.
- Keep `metadata.json` and the schema in sync, and add the helper to `install.sh`, `meson.build` and the RPM spec. The
  NOTICE gets the model's license. The capture helper uses `gstreamer1-plugins-good` and `pipewire-gstreamer`.
- `extension.js`: register `['rambler', ['rambler.js', 'RamblerFeature'], ['user']]`.

The source and RPM installs ship `data/rambler-requirements.txt`. The engine and model downloader are installed
into the private venv when Dictation is enabled.

## Tests
- **Unit (gjs):** the hold state machine with a fake helper and a fake clock:
  - a tap;
  - release of D first, and release of Super first;
  - Escape, the 30 s cap, and the window changing before the result;
  - modifiers still down when the result arrives;
  - no IM focus at press, IM focus that returns late, and IM focus that never returns (copy with a paste hint);
  - terminal newline flattening, and the leading space and case rule;
  - privacy off, muted and no-mic paths never send `start`;
  - `disable()` during listening, writing and insertion (modal popped, unredirect paired, helper killed,
    clipboard untouched).
- **Unit (Python):** `rambler_cleanup` tests, and helper protocol tests in fake mode.
- **Probe** (`tools/probe/`, added to `coverage.json`), with `ANDROMEDA_RAMBLER_FAKE="So let's meet on Thursday."`:
  - hold Super+D for 600 ms over a GTK4 entry: the pill shows, the text is committed through the IM path, and the pill
    fades;
  - hold, then Escape: nothing is inserted;
  - a tap shows the hint.
  - hold over a GTK4 entry without IM focus: the transcript goes to the clipboard and the pill shows the paste
    hint. The entry and clipboard history stay unchanged.
  - Screenshots in light and dark, at scale 1, 1.667 and 2, and with Large Text.
- **Nested, real mic** (after the gate): dictate into Text Editor, a GTK4 entry, Chromium and Ptyxis (IM path). Check
  the mic indicator shows only while holding, the helper RSS, and that slow frames are 0.

## Not in v1 (later revisions, only after the user has used v1)
- Auto-paste for clients without text-input (XWayland, Qt with `QT_IM_MODULE=ibus`): needs a single-payload
  snapshot via `Meta.Selection.transfer_async` + `SelectionSourceMemory` staging checked with `is_active()`; rich text
  would come back as plain text.
- A setup and What's new card (opt-in), a Quick Insert row that teaches the shortcut, and a one-time caret tip (needs
  caret tracking).
- An Undo chip (a synthesized Ctrl+Z suspends a terminal job; the app's own Ctrl+Z works), a mic picker, and a caret
  anchor.
- LLM polish (only if it passes its own gate: ≤ 1.5 s more, ≥ 90 % right, no change in meaning), voice edits and
  learned words.
- No top-bar icon, now or later. GNOME's mic indicator is the status.

## Rev 1 (2026-11-30): ship in 1.0 Beta 4 as Experimental; gate from real use
The only usable mic is on the user's laptop, which gets Andromeda through releases. The user chose to ship Dictation in
1.0 Beta 4 as **Experimental, off by default**, and to judge the gate from real use instead of recorded clips. This
replaces "it does not merge until the laptop gate passes": it merges, opt-in, and **is pulled before 1.0 if the
real-use gate fails.**
- **Label.** The prefs group title is "Dictation", with the subtitle "Experimental. Speech is turned into text on
  this device." The settings-index entry keeps its keywords.
- **Engine install on enable.** Turning `rambler-enabled` on installs the speech engine, then downloads the model, both
  without sudo:
  - A private venv at `$XDG_DATA_HOME/andromeda/rambler-venv`, created with system `python3 -m venv` (no
    `--system-site-packages`).
  - Installed with `pip install --require-hashes --no-deps --only-binary=:all: --disable-pip-version-check -r data/rambler-requirements.txt`. The
    file is hash-pinned for Fedora 45 x86_64 / Python 3.15, and the install is about 320 MB.
  - **No telemetry.** `openvino-telemetry` is deliberately left out of the file: nothing in the runtime imports it.
  - If the venv's Python version doesn't match the wheels, or pip fails, the status is "Couldn't install the speech
    engine. Retry".
  - Turning Dictation off keeps the venv and models. The Andromeda uninstall (spec 28) removes `rambler-venv`,
    `models/rambler` and the `rambler` cache.
- **Engine and model.** OpenVINO GenAI only, so the faster-whisper backend is dropped from the shipped helper. It stays
  in the bench. The model is `OpenVINO/whisper-small.en-int8-ov` (Apache-2.0), on the NPU when an Intel NPU is present,
  else CPU. If the NPU fails to compile or load, it falls back to CPU once and remembers the fallback until the next
  model download.
- **Process split.** The capture helper keeps running on system `python3`, because it needs `gi` and GStreamer. The
  speech worker runs on the venv's Python.
- **Real-use gate.** Each completed dictation writes one journal line, never any text:
  `Andromeda dictation: audio 4.2 s, engine 612 ms (NPU), release→text 655 ms`. The engine time and device come from
  the helper's `result` event. The shell measures release to dispatch for an IM commit and writes `copied` for a
  clipboard delivery. The line is written with `console.log` while Dictation is Experimental.
  - **Gate:** over the user's first day of use, p90 release→text ≤ 1.0 s for dictations ≤ 20 s, and the user finds the
    accuracy acceptable. Otherwise Dictation comes out before 1.0.
- `tools/rambler-bench/` stays for engine comparisons and is no longer required for the merge.

## Rev 2 (2026-12-03): Dictate from Drop-in, tap-to-talk, a one-time ready notice
User 2026-12-03: "Quick insert doesn't have a way to activate rambler". Design by fable-solver, accepted by the user
as is. This takes the "Quick Insert row" item from *Not in v1* and goes further: the row really starts dictation, so
it works with a mouse or a touchscreen, where hold-to-talk never can. ChromeOS Search+D is a toggle and Gboard's mic is
tap-to-start, so a toggle mode is the faithful primitive.

### A. Shared context capture (`features/rambler.js`)
- Move the body of `_press` that builds the context into an exported pure-ish function
  `dictationContext(window)` → `{window, beforeCaret, hadImFocus, terminal}` (same rules as now: `hadImFocus` from
  `Main.inputMethod.currentFocus`, `beforeCaret` from `getSurroundingText()`, `terminal` from `isTerminal`).
  `_press` calls it and adds `mask`, `keycode`, `shortcut` as today. No behavior change for Super+D.
- Module-level `let activeRambler = null;` set in `enable()` after the session exists, cleared first thing in
  `disable()` (same pattern as `activeClipboard` in `features/clipboard.js`). Exports:
  - `dictationAvailable()` → `activeRambler !== null`.
  - `dictationShortcutLabel()` parses the first `rambler-shortcut` accelerator as text. Return `''` if the list is
    empty, the accelerator fails `/^((?:<[A-Za-z0-9_]+>)*)([A-Za-z0-9_]+)$/`, or a modifier is unknown. Match
    modifier names case-insensitively. Display Super (`super`, `mod4`) first, followed by Ctrl (`control`,
    `primary`, `ctrl`, `ctl`), Alt (`alt`, `mod1`), Shift (`shift`, `shft`) and the key. Join the labels and key
    with `+`, as in `<Super>d` → `Super+D`. Format the key directly from the string by uppercasing its first
    character and preserving the rest, giving `F23`, `Space`, `Above_Tab` and `XF86AudioMute`. Preserve `0x`
    keycodes as written.
  - `startDictation(context)` → returns false and does nothing unless `activeRambler` exists and its session phase is
    `idle`. Otherwise sets the pill monitor from `context.window?.get_monitor()` (else the current monitor) and calls
    `session.press({...context, toggle: true, mask: 0, keycode: null, shortcut: dictationShortcutLabel()},
    this._microphoneMessage())`, then returns true.
- Never call `Main.inputMethod` from the Drop-in row's action (Drop-in's own entry has IM focus by then).

### B. Tap-to-talk session (`lib/ramblerSession.js`)
- A context with `toggle: true` listens until finished. `keyReleased` and `modifiersChanged` are already no-ops
  without a keycode or mask; keep it that way.
- `_release` skips the tap rule when `this._context.toggle` (a toggle never shows "Hold … and speak").
- New public `finish()`: when phase is `holding` and the context is a toggle, and at least `TAP_TIME` (300 ms) has
  passed since `press`, run `_release()`. Earlier calls are ignored (they don't cancel). Not a toggle → no-op.
- The 30 s `HOLD_LIMIT` finishes a toggle exactly as it finishes a hold. Insertion, copy fallback, messages and
  timing log are unchanged; the timing log's `release→text` counts from the finish.
- `pill.listening(toggle)` gets the flag (see C).

### C. Pill and input while a toggle listens (`features/rambler.js`)
- Subtitle while listening: hold → `Let go to type · Esc cancels` (unchanged); toggle →
  `Enter to type · Esc cancels`. Title stays `Listening`.
- Key presses on the pill's `Clutter.KeyController`:
  - Escape cancels (unchanged, both modes).
  - Toggle only: `Return`, `KP_Enter`, `ISO_Enter` and `space` call `session.finish()`. Ignore autorepeated presses
    (`Clutter.EventFlags.FLAG_REPEATED` on the current event); `finish()` already ignores the first 300 ms.
  - Every other key stays swallowed (`EVENT_STOP`), as now.
- Pointer press or touch begin while `holding`:
  - Hold: cancels (unchanged).
  - Toggle: inside the pill's transformed extents (`get_transformed_extents()`, tested against the event's stage
    coordinates; never `get_allocation_box()`) → `finish()`; outside → cancel.
- The grab, its revoke → cancel, privacy → cancel, `disable()` and the unredirect pairing are unchanged: a toggle
  listens in phase `holding`, so all existing paths cover it.

### D. Drop-in "Dictate" row (`features/quickInsert.js`)
- In `open()`, right after `this._window = global.display.focus_window;` and before anything takes key focus or
  pushes modal: `this._dictation = dictationAvailable() ? dictationContext(this._window) : null;`. Clear it in
  `_destroyPopup()`.
- Zero state only (category "all", empty query): a row in the same group as the Caps Lock row, **above** it:
  `this._row('Dictate', '', action, {icon: 'audio-input-microphone-symbolic', end: badge})` where
  the badge is "Hold " + `dictationShortcutLabel()` (no badge when the label is empty). The group becomes `[dictate, caps]`.
- Shown only when `this._dictation` is non-null (Dictation enabled and running). When Dictation is off, nothing is
  shown and Drop-in never offers to turn it on (enabling installs ~320 MB; consent stays in prefs). Not gated on
  model status: the pill already says "Installing speech engine…" / "still downloading (n%)".
- Enter and click both go through the row's normal activation. The action leaves Drop-in open unless the live
  entry is empty and the category is `all`. Then it saves `this._dictation` and passes that context to
  `startDictation` after closing. The Enter release reaches the pill without a matching keycode and has no effect.
- Not in search results and not under any category; no new keys or strings beyond the row.
- Spec 18 gets a one-line pointer to this section under its zero state.

### E. One-time "Dictation is ready" notice (`features/rambler.js`, schema)
- New key `rambler-ready-notified` (b, default false), summary "Dictation ready notice shown". State only, **no
  prefs row**.
- In `_setStatus`, when the status becomes `ready` and the key is false: set it to true, then show one notification.
  Never again after that (not per login, not per toggle; `_prepare()` reports ready at every enable, so the key is
  what stops repeats).
- `MessageTray.Source({title: 'Dictation', iconName: 'audio-input-microphone-symbolic'})`, added with
  `Main.messageTray.add(source)`; `MessageTray.Notification({source, title: 'Dictation is ready', body,
  isTransient: false, urgency: MessageTray.Urgency.NORMAL})`. Set `notification._andromedaSilent = true` before
  adding it to the source to suppress the default sound.
  Body: "Hold <label> and speak." with the label from `dictationShortcutLabel()`, or "Pick Dictate in Drop-in and
  speak." when the label is empty.
- `disable()` destroys the source if it still exists (losing an unread notice on lock is accepted: it's a hint).

### F. Docs
- README shortcuts table, after Clipboard history: a row "Dictation (Experimental, off by default)" with
  the shortcut cell: Hold `Super` + `D`, or Dictate in Drop-in.

### G. Out of scope (fable-solver, accepted)
No top-bar, Quick Settings or app-drawer mic; no caret tip; a tap of Super+D keeps its hint and never starts
hands-free listening; no setup or What's-new card while Dictation is Experimental; no silence auto-stop, no sounds,
no repeated tips; Drop-in never enables Dictation.

### Rev 2 checks
- Unit (`tools/rambler-session-test.js`): toggle press listens with the toggle subtitle flag; `finish()` before
  300 ms is ignored, after 300 ms stops and writes; key release and modifier change are ignored; no tap hint for a
  short toggle; Esc (`cancel`) cancels; the 30 s cap finishes; `disable()` while a toggle listens pops the grab and
  cancels the helper.
- Unit (`tools/quick-insert-test.js`): the Dictate row appears in the zero state with Dictation available, sits
  above Caps Lock, and passes the context captured in `open()` to `startDictation`. A stale selection leaves Drop-in
  open after the live entry changes or the category changes.
- Unit (`tools/rambler-session-test.js`): format `<Super>d`, `<Control><Shift>space`, `<Super><Shift>F23` and
  `<Super>Above_Tab`. Return an empty label for `[]`, `garbage<` and `<Hyper>d`. The ready notice is silent before
  it reaches the tray and fires once on the first `ready` when the key is false.
- Probe (`tools/probe/dictation.js`, register in `coverage.json` under **both** `dictation` and `quick-insert`):
  - `dictationDropIn`: with the fake helper, focus the GTK4 entry, open Drop-in, Enter on Dictate, wait 400 ms, Enter;
    expect the fake text in the entry through the IM path; log `dictation drop-in: finish→text <n> ms`; fail above
    500 ms (fake helper delay included as in `dictationHold`).
  - `dictationDropInClick`: same, but finish with a click on the pill.
  - `dictationDropInOutside`: start the same way, click outside the pill → nothing inserted, pill gone, modal popped.
  - Run through `tools/probe/select.sh` at s1, s1667, s2 and Large Text.

## Rev 3 (2026-12-06): setup page and a What's New card
User 2026-12-06: "add a What's New card for dictation, also, this should show up in the first install page". This
lifts two items from Rev 2 G: "no setup card" and "no What's-new card" while Experimental.
- First-run setup gets a Dictation choice page, default No thanks, that shows where the engine can install: spec 29
  Rev 14.
- Tips (spec 113) lists Dictation in What's new for 1.0 Beta 6 with a "See tip" button. The Dictation tip stays
  visible while Dictation is off and links to its settings.
- Everything else in G stands: no top-bar, Quick Settings or app-drawer mic, no caret tip, no repeated tips, and
  Drop-in never turns Dictation on.

## Rev (2026-12-11): the engine install keeps pip's downloads out of /tmp
/tmp is RAM on Fedora. pip unpacks its wheels there (57 MB for openvino alone) and leaves them when it is killed, which
happens when an install is canceled or the Shell quits; 780 MB had piled up on 2026-12-11. The helper now gives pip a
`TMPDIR` inside the engine's own folder on disk. It is removed after a successful install, and with the whole folder
after a failed or interrupted one.

## Rev 4 (2026-12-11): the pill re-centers when its text settles to a different width on the first show at a fractional scale.
