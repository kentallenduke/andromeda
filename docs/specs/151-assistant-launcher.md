# 151 Assistant launcher (withdrawn in Rev 2); Mira removed

User, 2026-12-19: "Mira is so buggy and unreliable. Is it worth keeping?", then, after mockups: "cut Mira and build the
assistant launcher" and "make sure mira is cut cleanly".
Mockups (light + dark): https://claude.ai/artifact/Jp56hM4Z5zZ7WPzjobmngT. This spec wins where they differ.

**Rev 2** (user, 2026-12-19, v58): "Should we remove Assistant as well since we're now just using Glint?" ... "yes to both"
(remove it, in v58). Earlier the same day the user scrapped an assistant overlay and settled on pinning AI apps to the
taskbar for long chats. **Parts B and C are withdrawn**; part A (Mira cut) stays. What changes:

- **R1. No Super+A launcher.** Delete `features/assistantLauncher.js` and its `extension.js` entry. Super+A ("Show all apps")
  goes back to spec 10's rule: it does nothing while the app drawer is on. `features/stockAppGrid.js` loses
  `setAssistantAppGridHandler` and every launcher branch; its handler is the plain pre-151 one.
- **R2. Assistant windows keep only what Glint uses.** In `features/assistantWindows.js` delete `assistantPanelRect`,
  `_launcherPlacement`, `_launcherPending`, `windowFor`, `reveal`, `togglePending`, the launcher `open` path, and the
  `panelRect` / `launcherPlacement` / `settlePanel` branches in the window watch. `lib/webWindowPlacement.js` loses
  `settlePanel` if nothing else calls it. Everything Glint calls stays and behaves the same.
- **R3. One assistant choice: Glint's.** `glintAssistant(settings)` returns the `ASSISTANTS` entry for
  `magic-pointer-assistant` (else `ASSISTANTS[0]`), with no second argument. `usesLocalAssistant(settings)` is
  `glintAssistant(settings).id === 'local'`. Delete `migrateAssistant`.
- **R4. Keys.** Remove `assistant-placement` from the schema, `lib/settingsReset.js` and `lib/settingsIndex.js`. Keep
  `assistant` and `magic-pointer-follows-assistant` in the schema **only** for R5; their summaries become `Unused since spec 151
  Rev 2; read once to carry a version 57 pick into magic-pointer-assistant`. They stay in the Reset All list and leave settings search.
- **R5. Carry a v57 pick over, once.** New pure `carryAssistantIntoGlint(settings)` in `lib/assistants.js`: when `assistant`
  has a user value, then if `magic-pointer-follows-assistant` is true and `assistant` isn't `''` and differs from
  `magic-pointer-assistant`, set `magic-pointer-assistant` to it; then `reset('assistant')` and
  `reset('magic-pointer-follows-assistant')`. With no user value on `assistant` it does nothing (so it runs once). Called at the
  start of the user session's runtime, before features are enabled (`extension.js` `_enableFeatures`, which every
  startup path calls, so Glint's eligibility check already sees the carried pick), and once when Andromeda Settings opens (`prefs.js`, before pages are
  built). When `set_string` fails (a locked key), it returns without resetting, so a later run can carry it.
- **R6. Settings.** Delete the **Assistant** page (sidebar entry, page, its search rows, the `prefs-initial-page`
  `'assistant'` target). Glint's **Assistant** row loses the `Change in Assistant` button and every
  `magic-pointer-follows-assistant` / `assistant` read; picking writes `magic-pointer-assistant` only. The local model rows on
  Glint's page are unchanged.
- **R7. Setup.** Delete setup's **Assistant** page (C2): its `OPT_PAGES` entry, choice, apply write, page branch,
  illustration and the `setupFirstRun` / probe page lists that name it. A saved setup progress file that still holds an
  `assistant` key loads without error and ignores it. The setup-time model download (`_queueLocalModelDownload`, added by
  151 C) goes with the page: as before version 57, the model comes from Glint's own "This computer" first-run screen and
  Glint's Settings rows.
- **R8. Glint's first run** (`features/magicPointerSetup.js`): `Choose your assistant` → Next writes
  `magic-pointer-assistant` when it differs; no `follows` / `assistant` logic.
- **R9. Checks.** Replace `tools/assistant-launcher-test.js` with `tools/glint-assistant-test.js`: `glintAssistant` (each id,
  unknown id → Gemini), `carryAssistantIntoGlint` (follows + pick → copied and both keys reset; follows false → not copied, both
  reset; `''` → not copied, reset; no user value → no writes; run twice → second run writes nothing). Update
  `tools/assistant-settings-test.js` (Glint row only, no Assistant page; rename it if it no longer tests anything but Glint's row),
  `tools/settings-index-test.js`, the setup tests and `tools/run-unit-tests.sh`. Remove the `assistantLauncher` probe step from
  `tools/probe/probe-ext/` and `tools/probe/coverage.json`; drop the Assistant page from probe setup page lists.
- **Not changed:** Glint's selection, hand-off, actions, engines, browser-missing notice, local answer window, Dictation.

**Rev 1** (user, 2026-12-19, v58): Super+A Gemini on the 2560x1440 external monitor "looks bad": the full-height dock was a
440x1390 strip. User picked "Too tall and narrow" and a "Floating card" shape: B2 `panel` placement is now a bottom-right card
at most 480x860 (settings label unchanged). Brave's own `--app` title bar stays (the browser draws it).

**Replaces:** specs 142 (Mira), 148 (Mira proactive) and 150 (Mira's conversation), all **Removed**; spec 103 Rev 5
(Dictation through Mira) is **withdrawn**; spec 29 Rev 22 (Mira's setup page) is **replaced** by part C below; spec 144's
Mira page is gone (the Agents page stays).

## What the user sees
- **Super+A** (whatever GNOME's "Show all apps" shortcut is set to) opens the chosen assistant beside the user's work, and
  pressing it again hides it. Choices: **Claude**, **Gemini**, **ChatGPT** (their own websites, in the same Chromium app
  window Glint already uses) or **On this computer** (Andromeda's local model, in the plain local answer window Glint already
  uses). Or **None**.
- **Glint asks the same assistant** unless the user picks another one for Glint.
- **Dictation** (Super+D) stays exactly as it was before spec 103 Rev 5: its own pill, rule-cleaned on-device text, local only.
- **Mira is gone**: no Super+M pill, menu, window, face, voices, "Hey Mira", planner, routines, jobs, offers, day brief,
  second opinions or kept chats. Nothing of hers is left on disk after the first login with this version.

## Not in it
- No chat UI of Andromeda's own beyond the existing local answer window. No voice input or spoken answers in the launcher.
- The websites can't use Andromeda's desktop tools (spec 141's MCP server). Desktop control stays in Claude Code and Codex.
- No Super+Space (GNOME's keyboard-layout switch). Glint keeps Super+G.

---

## A. The clean cut (build A)

### A1. Delete
Every Mira-only file, with its tests and probes:
- `features/mira*.js`, `features/voice.js`, `features/voicePrompt.js`, `features/voiceTimerChip.js`
- `lib/mira*.js` (except what A3 moves out first), `lib/voiceCommands.js`, `lib/voiceShortcut.js` (after A4 takes what it
  needs), `lib/voiceTimers.js`, `lib/spokenLines.js`, `lib/claudeConnectors.js` if only Mira uses it (check every importer),
  `settings/addons/voice.js`, the Mira entry in `lib/addons.js`
- `mira/` except what A3 moves out, `andromeda-mira-wake.py`, `andromeda-mira-search.py`, `data/wake/`,
  `data/mira-voice-requirements.txt`, `data/mira-search-requirements.txt`, `icons/org.gnome.Andromeda.Mira.svg`,
  `icons/mira-conversation-symbolic.svg` and any icon only Mira draws
- `tools/mira-*`, `tools/voice-*`, `tools/probe/voice.js`, `tools/probe/miraProactive.js`, `tools/probe/dictationMira.js`,
  and their `tools/probe/coverage.json` areas (`voice`, `mira-proactive`, `dictation-mira`)
- stylesheet blocks used only by Mira (`.andromeda-mira-*`, `.andromeda-voice-*`); dynamicColor's Mira rules; `voice` in
  `lib/panelOrder.js`; `andromeda-voice-timer` in `features/panelOverflow.js`
- `MIRA_PROMPT` in `lib/localModel.js`; Mira's rows in `lib/settingsIndex.js`, `lib/settingsReset.js`, `lib/whatsNew.js`,
  `lib/codexReply.js`; `openForMira`/`cancelMiraPick` in `features/magicPointer.js`
- Packaging: `meson.build`, `packaging/andromeda.spec`, `helper/verify.py`, `tools/package-test.sh` lose every Mira file and
  requirement. `python3-onnxruntime` (Recommends) goes if only "Hey Mira" used it; check Dictation and Glint first.

After the cut, `grep -rniE 'mira|voice-(shortcut|wake|ask|speak|assistant|planner|plan|search|second|jobs|offers|brief|routines|calendar|connected|history|local-model|dictation)|addon-voice'`
over the repo (excluding `docs/`, `wt/`, `node_modules/`, `.git/` and `lib/retiredMira.js` with its test) finds nothing.
Specs keep their history.

### A2. Schema
Remove `addon-voice` and every `voice-*` key (the full list is in A5). `rambler-*`, `local-model-*` and
`magic-pointer-*` keys stay. Check with `glib-compile-schemas --strict --dry-run schemas/`. `metadata.json` is unchanged.

### A3. What survives, untangled
- **Dictation** (spec 103 without Rev 5): `features/rambler.js` drops the `mira` object, `_wantsMira`, the `addon-voice`
  watch, tidy, wake, "Use my words" and spoken fixes. `features/speechFeature.js` drops the Mira pill
  (`miraFaceActor`, `miraPillArt`, `miraAnswer`, `miraBus` imports, the `mira` flag). Plain-pill refactors from Rev 5 that don't
  mention Mira may stay. `lib/ramblerSession.js` loses its Mira paths. `lib/speechService.js` loses `MiraSpeech` and
  `prepare-mira`. `andromeda-rambler.py` loses text-to-speech (`say`, `hush`, `prepare-mira`, `prepare-voice`, the voice
  worker, `VoicePlayback`, `VOICE_*`, `--keep-speech`) and keeps speech-to-text unchanged. `lib/ramblerHelper.js` loses
  the voice helpers, `VoiceStatusProxy`, `VOICE_OBJECT_PATH` and the `VoiceStatus`/`WakeStatus`/`DownloadVoice`/`RetryWake`
  members; Dictation's status interface is otherwise unchanged. Dictation's Settings group stays where it is and loses the
  two Mira-only switches.
- **Local answer window**: `magic-pointer-local.js` keeps working with no `mira/` import. Move what it needs from
  `mira/localAnswer.js` and `mira/answer.js` (and `installMiraStyle`'s CSS, `lib/miraInputPrivacy.js`) into `local-answer/`
  (`local-answer/answer.js`, `local-answer/view.js`, `local-answer/style.js`, `local-answer/inputPrivacy.js`), with Mira's
  names, `_mira` branches, `miraBus`/`miraHelp`/`miraRing` uses and `MIRA_PROMPT` removed. Keep "Ask Claude instead"
  (`Ask ${provider.name} instead`) and the answer credits that aren't Mira's.
- `cleanText` moves from `lib/miraPlan.js` to `lib/appPick.js`; the widgets' `'mira-picture'` image mode is renamed
  `'answer-picture'`; temp-dir names `andromeda-mira-*` in `lib/claudeCall.js`/`lib/codexCall.js` become
  `andromeda-ai-*` (or the files go, if only Mira calls them).
- **Glint** (`features/magicPointerOverlay.js`): the local provider always uses the plain local window; delete the
  `request.mira`/`addon-voice` branch, `_sendMiraLocal`, `askInstead`'s Mira path, `_localHelp`, `stopMiraLocal`, the
  `'Mira'` window title match and the `mira/...` settings links.
- **Setup**: `setup/setupDialog.js` loses the Mira page and its notes; `setup/setupGate.js` no longer takes Super+M;
  `setup/illustrations.js` loses `drawMira`/`MiraFace`. Part C adds the Assistant page in the same place.
- `lib/uninstall.js` calls `removeMira()` (A4) in place of its Mira lines.

### A4. Leftovers on the user's computer: `lib/retiredMira.js`
Like `lib/retiredGoogleDrive.js`: `extension.js` runs it once per session after enable, idle-priority, and
`lib/uninstall.js` runs it too. Each step is best effort, logs one line on failure and never blocks the session. Remove,
when present:
- `~/.local/share/andromeda/mira/` (kept chats), `mira-search-venv/`, `mira-voice/`, `models/mira-search/`,
  `models/mira-voice/`, `models/.mira-voice.lock`
- `~/.cache/andromeda/mira-claude-usage.json`, `mira-day.json`, `mira-jobs/`
- `~/.local/state/andromeda/mira-window.json`
- `~/.local/share/applications/org.gnome.Andromeda.Mira.desktop` (written by `lib/miraDesktopEntry.js`)
- Super+M: if `voice-shortcut-taken` was true, give Super+M back to `org.gnome.shell.keybindings toggle-message-tray`
  exactly as `giveBackShortcut` does today (copy the minimal code into `retiredMira.js`; `lib/voiceShortcut.js` goes).
  The flag is read from dconf (`dconf read /org/gnome/shell/extensions/andromeda/voice-shortcut-taken`) since the key
  leaves the schema.
- Stored values of the removed keys: `dconf reset` each `/org/gnome/shell/extensions/andromeda/<key>` from A5, last.
Paths are fixed (`lib/ownedFiles.js` `fixedFile`/`removeTree`), never built from file contents. Done once: a run that
finds nothing to remove does no further work (a quick existence check, no subprocess). `tools/retired-mira-test.js`
builds a fake home with every item, runs the cleanup twice, and checks that everything is gone, nothing else is touched
(Dictation's `rambler-venv/` and `models/rambler/`, `model-server/`, other Andromeda files) and Super+M is restored.

### A5. Removed keys
`addon-voice`, `voice-shortcut`, `voice-shortcut-taken`, `voice-wake-word`, `voice-ask`, `voice-speak`,
`voice-dictation-tidy`, `voice-dictation-fix`, `voice-assistant`, `voice-local-model`, `voice-plan`, `voice-planner`,
`voice-search`, `voice-search-folders`, `voice-second-opinion`, `voice-second-opinion-chatgpt`, `voice-jobs`,
`voice-jobs-daily`, `voice-offers`, `voice-offers-off`, `voice-brief`, `voice-brief-mail`, `voice-routines`,
`voice-calendar-add`, `voice-connected`, `voice-ask-claude`, `voice-history`, `voice-history-days`, plus any other
`voice-*` key the schema has.

### A6. Checks for build A
`tools/run-unit-tests.sh && tools/lint.sh`, the schema dry run, `tools/package-test.sh`. Probes: `dictation`,
`dictation-entry`, `glint-dictation`, `glint-local` (rewritten for the plain window, no Mira branches), `startupModules`,
setup. Mixed tests are trimmed, not deleted: `settings-index-test`, `settings-reset-test`, `uninstall-test`, `setup-test`,
`settings-app-test`, `addons-test`, `speech-service-test`, `magic-pointer-chromium-start-test` (it reads
`mira/localAnswer.js`; point it at `local-answer/`).

---

## B. The launcher (build B)

### B1. Keys
- `assistant` (s, default `''`): `''` (None), `claude`, `gemini`, `chatgpt`, `local`.
- `assistant-placement` (s, default `'panel'`): `panel` or `window`.
- `magic-pointer-follows-assistant` (b, default true). `magic-pointer-assistant` stays as Glint's own choice.
- **Glint's effective assistant** = `assistant` when `magic-pointer-follows-assistant` is true and `assistant` isn't `''`,
  else `magic-pointer-assistant`. One function in `lib/assistants.js` (`glintAssistant(settings)`), used everywhere Glint
  reads its provider today.
- **Update from an earlier version:** at the first enable, if `assistant` has no user value and setup is finished, set it
  once (None when `magic-pointer-assistant` has no user value, so a Glint-only pick after Reset All isn't taken for upgrade
  data) to
  `magic-pointer-assistant`'s value, so Super+A works at once for people who already use Glint. Under 16 GB of memory
  (`canRunLocalModel()` false) `local` becomes `''`.

### B2. Super+A
- **The key**: no new accelerator. While `assistant` isn't `''`, the launcher sets the handler of GNOME's
  `toggle-application-view` action (as `features/stockAppGrid.js:126` does) to toggle the assistant. With `assistant` `''`
  the action behaves as today: nothing while the app drawer is on (spec 10), the stock app grid while it's off. One owner:
  the launcher and `stockAppGrid` must not overwrite each other's handler; whichever is enabled last restores the right one
  on disable, and turning the drawer off or on keeps the launcher's handler while an assistant is chosen.
- **Toggle**: the assistant's window is focused → minimize it. It exists but isn't focused (or is minimized) → activate it
  on the current desk. It doesn't exist → open it.
- **Open**: Claude, Gemini or ChatGPT → Glint's Chromium helper (`magic-pointer-chromium.js` through
  `_startWebHelper('chromium', provider.webUrl, placement)`), the same helper and window a Glint question uses, so a Glint
  question and Super+A share one window per site. The launcher uses the same engine Glint would use for that site
  (Chromium or WebKit). `local` → the local answer window (`magic-pointer-local.js`), empty, its
  field focused. With no model installed or no server, it shows its existing "no server" state with a button that opens
  Andromeda Settings at the model rows. The helper management moves out of the overlay into a module both Glint and the
  launcher use (for example `features/assistantWindows.js`), so the launcher works with Glint turned off.
- **Placement** `panel` (Rev 1): a floating card in the bottom-right of the work area of the monitor with the pointer, 12
  logical px from the right and bottom edges, width `min(480, workArea.width * 0.4)` and height
  `min(860, workArea.height - 24)` logical px, rounded to whole px. On a short work area (the 2560x1600 laptop at 1.667) it
  still runs nearly full height; on a tall one it stops at 860. JS sizes are logical
  (AGENTS.md: multiply only by `St.ThemeContext` `scale_factor`, never by the fractional monitor scale). The window is moved
  and sized when it first maps and when it is newly opened; bringing back an existing or minimized window only moves it to
  the current desk, unminimizes and activates it, so a window the user moved or resized stays where they put it. `window`: Glint's
  `_webWindowRect()` as today.
- **No Chromium-family browser**: a notification `Install a Chromium-based browser to use ${name}` with an `Open Settings`
  action to Glint's page (the existing browser row). Installing a browser afterwards works without logging out (the
  launcher retries after an app install). Flatpak Chromium rules from spec 29 Rev 17/19 apply unchanged.
- **Lock screen and login**: user session only (`session-modes` user); the handler is restored on disable.
- **Fullscreen**: the windows are normal app windows, so the fullscreen guard doesn't apply.

### B3. Glint follows
Everywhere Glint picks its provider (card label `Ask ${name}` / `Ask your local model`, the handoff, the local answer
window) it uses `glintAssistant(settings)`. The answer window's "Ask Claude instead" stays. Nothing else in Glint changes.

### B4. Checks for build B
`tools/assistant-launcher-test.js` (pure parts: effective assistant, migration, panel rect at scales 1, 1.667 and 2 with
Large Text, toggle decisions). Probe step `assistantLauncher` in `tools/probe/probe-ext/` + `coverage.json`: with
`assistant` `local`, Super+A's action opens the local window docked right, a second call minimizes it, a third activates it;
`''` restores the drawer's no-op; disable restores the stock handler. Run at `PROBE_SCALE=1`, `1.6666667` (2560x1600) and `2`.

---

## C. Settings and setup (build C)

### C1. Andromeda Settings: an **Assistant** page
After **Glint** in the sidebar, where Mira's page was. Groups, top to bottom (mockup "Settings, dark/light"):
1. **Your assistant**, description `Online ones are their own websites: you sign in there, and Andromeda never sees your
   account or chats.` Radio rows with the assistant's icon (`lib/assistants.js` `assistantIcon`):
   `Claude` / `claude.ai`; `Gemini` / `gemini.google.com`; `ChatGPT` / `chatgpt.com`;
   `On this computer` / `${model name}, downloaded. Private, works offline, needs 16 GB of memory` (no model yet:
   `Private, works offline, needs 16 GB of memory. Download a model in Glint's settings` with a `Download` button to the
   model rows); `None` / `${accelerator} shows all apps again` (accelerator label of `toggle-application-view`).
   Under 16 GB the `On this computer` row is insensitive with subtitle `Needs 16 GB of memory`.
2. **Opening it**: `Shortcut`, subtitle `Press again to hide it`, the current `toggle-application-view` accelerator shown
   as a key label (read-only; changed in GNOME Settings, Keyboard). `Opens as`, subtitle (Rev 1) `A side panel opens as a narrow card in
   the bottom-right corner; a window opens wider`, a two-button toggle `Side panel` / `Window` (`assistant-placement`).
3. **Works with it**: `Glint asks`, subtitle `Same as your assistant: ${name}` (or the chosen name), a dropdown
   `Same as your assistant`, `Claude`, `Gemini`, `ChatGPT`, `On this computer` (hidden under 16 GB). `Same as your
   assistant` sets `magic-pointer-follows-assistant` true; any other sets it false and writes `magic-pointer-assistant`.
   `Dictation stays on this computer`, subtitle `Hold Super+D and speak. Nothing is sent`, a link to Dictation's group.
Settings search (`lib/settingsIndex.js`) gets one row per row above, page `assistant`. Glint's own page keeps its
provider row but it shows the effective assistant and a link `Change in Assistant` while following.

### C2. Setup: an **Assistant** page (mockup row "Install setup", version **A**)
In place of Mira's page (after Web suggestions). Spec 29's page template: icon circle (`andromeda-chat-bubble-symbolic`),
title `Assistant`, body `Press Super+A to open your assistant beside your work, and again to hide it. Glint asks the same
one.` (the real accelerator label), note `Online ones are their own websites, under your account there. This computer keeps
everything here and downloads a model. Change it any time in Settings.` The right panel is the same 290x290 tile as the other pages'
illustrations (radius 24, padding 14, tinted from the accent by `setup/illustrations.js`; Large Text grows it past 290) and
holds four radio cards, centered (56 px, radius 16, 8 px apart, icon in a 36 px circle, name, subtitle; white with a 1 px
`#C9C9CF` border in light, `#2C2C31` with `#3A3A40` in dark; the picked card has a 2 px accent border and an accent-tinted
fill): `Claude` / `claude.ai`, `Gemini` / `gemini.google.com`, `ChatGPT` / `chatgpt.com`, `This computer` /
`Private, needs 16 GB` (hidden under 16 GB). **Nothing is picked at first**; `Turn on` is insensitive until a row is
picked; `No thanks` leaves `assistant` `''`. Choosing `This computer` with no model installed queues the same model download
Glint's page in setup queues (no second download path). Setup writes `assistant` at apply, never before. Light and dark per
spec 29's color table. Large Text: rows grow from their labels.

### C3. Checks for build C
`settings-index-test`, `setup-test` (page order, picked/none, 16 GB hiding, apply writes), prefs load test; probe the
setup page at scales 1, 1.667 and 2 and Large Text (`PROBE_MODE=setup`), and the Settings page.

---

## Builds and order
- **A** (Codex): the cut, A1-A6. Branch `151-assistant`.
- **B** (Codex, after A merges into the branch): B1-B4.
- **C** (Neon, in parallel with B, its own worktree off A): C1-C3. B owns the schema keys; C reads them.
- Reviews: `tools/review.sh` on each; spec-checker on each; one batched fix round each.

## Known limits
- Rev 2: if the first start of version 58 happens while the screen is locked (updates take effect at a fresh login, which
  starts unlocked), the one-time carry waits for the next login or for Settings to open. It only matters when Glint followed
  `On this computer` and no web engine is installed, where Glint stays off until then.
- The websites decide their own look and sign-in; Andromeda only opens, places, hides and hands Glint's questions over.
- A user who changed GNOME's "Show all apps" shortcut gets the assistant on that key. A user who cleared that shortcut
  still reads "Press Super+A" in setup (Settings shows it off).
- Turning Glint off while a site is still waiting for sign-in can let the question already sent go through once the
  user signs in (the launcher keeps the shared window).
- A cleanup interrupted by disabling the extension resumes at the next login, not in the same session. If giving Super+M
  back fails during uninstall, it isn't retried.
- Changing the Assistant choice while its window is still opening can let that window come forward once.
- If the work area changes between Super+A and the panel's first map (the shelf returning right after login), the panel
  can show at the old rect and then move into place. The panel settles for at most two seconds; a keyboard move to
  another monitor inside those two seconds is undone, and a second Glint site opened inside them can take the panel's
  size.
- On a computer with no web engine and no way to install Chromium, picking "This computer" in setup can still leave Glint
  off.
- With a network model server configured, "On this computer" is offered below 16 GB too: the model runs elsewhere.
- The "Glint asks" dropdown can show a stale selection when settings carried over from a bigger computer pin Glint to
  the local model below 16 GB.
- A4's "no subprocess when nothing to remove": the first session after the update runs `dconf dump` once to look for the
  retired keys, on every computer with a dconf database, then writes the marker and never runs again. Reading the dconf
  database in-process needs a library Andromeda doesn't use. If `dconf` itself fails, it retries (and logs) each session.
